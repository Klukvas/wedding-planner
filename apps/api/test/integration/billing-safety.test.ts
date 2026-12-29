/** Money under pressure: parallel purchases, wrong amounts, lost or wrong events. */
import type {
  CheckoutDto,
  FakeEventInput,
  StudioBillingDto,
  WeddingBillingDto,
} from '@wp/core/contracts/billing';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from 'vitest';
import { REPORTER } from '../../src/infra/tokens.js';
import { Reconciliation } from '../../src/modules/billing/reconcile.js';
import type { FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
import { signBody } from '../../src/providers/payments/signature.js';
import type { ErrorReporter } from '../../src/providers/sentry.js';
import { couple, ok, teammate, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type Client, type Reply, type TestApp } from './harness.js';
import { join as joinTeam, person, studio, weddingTeam, type Studio } from './studio-fixtures.js';

let t: TestApp;
let fake: FakePayments;
let alerts: MockInstance<ErrorReporter['capture']>;
beforeAll(async () => {
  t = await startTestApp();
  fake = t.app.get<FakePayments>(PAYMENTS);
  alerts = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
});
afterAll(() => t.close());
afterEach(() => alerts.mockClear());

const DAY = 86_400_000;
let serial = 0;
const buyer = () => {
  serial += 1;
  return couple(t, `safety${serial}@example.test`);
};
const reconcile = (now = new Date()) => t.app.get(Reconciliation).run(now);
const raised = () => alerts.mock.calls.map(([error]) => (error as Error).message);
const details = (reply: Reply) =>
  (reply.body as { error: { details?: Record<string, unknown> } }).error.details ?? {};

const pageId = (dto: { url: string }) => dto.url.slice(dto.url.lastIndexOf('/') + 1);
const complete = (client: Client, dto: { url: string }) =>
  ok(client.post<{ status: string }>(`/billing/fake/checkouts/${pageId(dto)}/complete`));
const checkout = (f: Fixture, body: object = {}) =>
  f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, body);
const start = (f: Fixture, body: object = {}) => ok(checkout(f, body), 201);
const billingOf = (f: Fixture) => ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`));
const studioCheckout = (s: Studio, body: object) =>
  s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, body);
const studioBilling = (s: Studio) => ok(s.client.get<StudioBillingDto>(`${s.base}/billing`));
const emit = (client: Client, input: Partial<FakeEventInput> & { requestId: string }) =>
  ok(client.post<{ status: string }>('/billing/fake/events', input));
const paymentOf = (requestId: string) => t.db.payment.findUniqueOrThrow({ where: { requestId } });
const pendingOf = (where: { weddingId?: string; studioId?: string }) =>
  t.db.payment.count({ where: { ...where, status: 'pending' } });

/** A signed event of the provider with whatever the test wants in it. */
const deliver = async (type: string, object: object, occurredAt = new Date()) => {
  const { rawBody, headers } = fake.sign(type, object, undefined, occurredAt);
  return t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
    ...headers,
    'content-type': 'application/json',
  });
};

/** `checkout.completed` as the provider would send it, with the given money facts. */
async function paid(requestId: string, order: object, subscription?: object) {
  const payment = await paymentOf(requestId);
  await ok(
    deliver('checkout.completed', {
      id: payment.providerCheckoutId,
      request_id: requestId,
      status: 'completed',
      product: { id: payment.providerProductId },
      order: { id: `ord_${requestId}`, ...order },
      subscription,
      metadata: { requestId },
    }) as Promise<Reply>,
  );
}

const slowProvider = (ms: number) => {
  const real = fake.createCheckout.bind(fake);
  const spy = vi.spyOn(fake, 'createCheckout').mockImplementation(async (request) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return real(request);
  });
  onTestFinished(() => spy.mockRestore());
  return spy;
};

describe('one open purchase per wedding', () => {
  it('opens one payment page for parallel clicks on a slow provider', async () => {
    const spy = slowProvider(400);
    // Both partners click, so that six clicks run at once (common/write-admission). Even so the
    // first click sometimes finishes before the others start, so three weddings race together.
    const race = async () => {
      const f = await buyer();
      const partners = [f.client, await teammate(t, f, 'couple')];
      const replies = await Promise.all(
        Array.from({ length: 8 }, (_, i) => checkout({ ...f, client: partners[i % 2]! })),
      );
      expect(replies.map((r) => r.status)).toEqual(Array(8).fill(201));
      expect(new Set(replies.map((r) => r.body.url)).size).toBe(1);
      expect(await t.db.payment.count({ where: { weddingId: f.weddingId } })).toBe(1);
    };
    await Promise.all([1, 2, 3].map(race));
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('gives the partner the same page and lets them pay it', async () => {
    const f = await buyer();
    const partner = await person(t, 'partner');
    const me = await t.db.user.findUniqueOrThrow({ where: { id: f.userId } });
    await joinTeam(
      t,
      { client: f.client, userId: f.userId, email: me.email },
      weddingTeam(f.weddingId),
      partner,
      { kind: 'couple' },
    );
    const first = await start(f);
    const second = await ok(
      partner.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}),
      201,
    );
    expect(second).toEqual(first);
    await complete(partner.client, second);
    expect((await billingOf(f)).plan.key).toBe('couple_full');
  });

  it('asks before replacing a page opened in a currency no longer sold', async () => {
    const f = await buyer();
    const first = await start(f);
    // A page opened in hryvnias before only the dollar price was offered.
    await t.db.payment.update({
      where: { requestId: first.requestId },
      data: { currency: 'UAH', amountMinor: 99900 },
    });
    const other = await checkout(f, { currency: 'USD' });
    expect([other.status, details(other)]).toMatchObject([
      409,
      { reason: 'checkout_open', requestId: first.requestId, currency: 'UAH', url: first.url },
    ]);
    const replaced = await start(f, { currency: 'USD', replace: true });
    expect(replaced.requestId).not.toBe(first.requestId);
    expect(await pendingOf({ weddingId: f.weddingId })).toBe(1);
  });

  it('never stays blocked by an abandoned page', async () => {
    const f = await buyer();
    const first = await start(f);
    await t.db.payment.update({
      where: { requestId: first.requestId },
      data: { createdAt: new Date(Date.now() - 3_600_000) },
    });
    const next = await start(f, { currency: 'USD' });
    expect(next.requestId).not.toBe(first.requestId);
    expect(await pendingOf({ weddingId: f.weddingId })).toBe(1);
  });

  it('records a second payment from an old page, alerts and shows it for a refund', async () => {
    const f = await buyer();
    const first = await start(f);
    const second = await start(f, { currency: 'USD', replace: true });
    await complete(f.client, second);
    expect(raised()).toEqual([]);
    await complete(f.client, first);
    const { payments, plan } = await billingOf(f);
    expect(plan.key).toBe('couple_full');
    expect(payments.map((p) => [p.requestId, p.status, p.refundDue])).toEqual(
      expect.arrayContaining([
        [second.requestId, 'paid', null],
        [first.requestId, 'paid', 'duplicate'],
      ]),
    );
    expect(raised().join()).toContain('duplicate');
    // Refunding the original leaves the other one as the purchase.
    await emit(f.client, { type: 'refund.created', requestId: second.requestId });
    const after = await billingOf(f);
    expect(after.plan.key).toBe('couple_full');
    expect(after.payments.find((p) => p.requestId === first.requestId)!.refundDue).toBeNull();
  });

  it('makes up for a lost completion of a replaced page', async () => {
    const f = await buyer();
    const first = await start(f);
    await start(f, { currency: 'USD', replace: true });
    await emit(f.client, {
      type: 'checkout.completed',
      requestId: first.requestId,
      deliver: false,
    });
    await reconcile();
    expect(await paymentOf(first.requestId)).toMatchObject({ status: 'paid' });
  });

  it('answers 503 when the provider is down, and works again afterwards', async () => {
    const f = await buyer();
    const spy = vi
      .spyOn(fake, 'createCheckout')
      .mockRejectedValue(new Error('Payment provider answered 500 on /checkouts'));
    onTestFinished(() => spy.mockRestore());
    const reply = await checkout(f);
    expect([reply.status, errorCode(reply)]).toEqual([503, 'unavailable']);
    spy.mockRestore();
    await start(f);
    expect(await pendingOf({ weddingId: f.weddingId })).toBe(1);
  });

  it('rebuilds a purchase that a restored backup no longer knows', async () => {
    const f = await buyer();
    const dto = await start(f);
    const { providerCheckoutId, providerProductId } = await paymentOf(dto.requestId);
    await t.db.payment.delete({ where: { requestId: dto.requestId } });
    await ok(
      deliver('checkout.completed', {
        id: providerCheckoutId,
        request_id: dto.requestId,
        product: providerProductId,
        order: { id: 'ord_restored', amount: 3900, currency: 'USD' },
        metadata: { requestId: dto.requestId, userId: f.userId, weddingId: f.weddingId },
      }) as Promise<Reply>,
    );
    expect((await billingOf(f)).plan.key).toBe('couple_full');
    expect(raised().join()).toContain(dto.requestId);
  });
});

describe('the money of an order', () => {
  it.each([
    ['another currency', { amount: 100, currency: 'EUR' }, 'currency'],
    ['less than the price', { amount: 100, currency: 'USD' }, 'underpaid'],
    [
      'a discount',
      { amount: 3900, currency: 'USD', amount_paid: 3900, discount_amount: 500 },
      'underpaid',
    ],
    ['nothing to check', {}, 'unverified'],
  ])('grants nothing for %s', async (_name, order, why) => {
    const f = await buyer();
    const { requestId } = await start(f);
    await paid(requestId, order);
    const { plan, payments } = await billingOf(f);
    expect(plan.key).toBe('couple_free');
    expect(payments).toMatchObject([{ status: 'held', refundDue: why }]);
    expect(raised().join()).toContain(why);
  });

  it('accepts tax on top and rounding, and keeps what was paid', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    await paid(requestId, {
      amount: 3900,
      currency: 'usd',
      sub_total: 3900,
      tax_amount: 897,
      amount_due: 4797,
      amount_paid: 4796,
    });
    const { plan, payments } = await billingOf(f);
    expect(plan.key).toBe('couple_full');
    expect(payments).toMatchObject([
      { amountMinor: 3900, paid: { amountMinor: 4796, currency: 'USD' }, refundDue: null },
    ]);
    expect(raised()).toEqual([]);
  });

  it('does not start a studio plan paid for too little, and lets it be cancelled', async () => {
    const s = await studio(t, null);
    const dto = await ok(studioCheckout(s, { planKey: 'studio_brand' }), 201);
    const { providerProductId } = await paymentOf(dto.requestId);
    // The provider must know the subscription before it can accept a cancellation.
    await fake.completeCheckout(pageId(dto));
    const subscription = {
      id: `sub_fake_${dto.requestId}`,
      product: providerProductId,
      status: 'active',
      current_period_end_date: new Date(Date.now() + 30 * DAY).toISOString(),
      metadata: { requestId: dto.requestId, studioId: s.studioId },
    };
    // The subscription event may arrive first; the money check must still take the plan back.
    await ok(deliver('subscription.active', subscription) as Promise<Reply>);
    await paid(dto.requestId, { amount: 100, currency: 'USD' }, subscription);
    await ok(deliver('subscription.paid', subscription) as Promise<Reply>);
    const billing = await studioBilling(s);
    expect(billing.subscriptions).toMatchObject([{ status: 'incomplete', active: false }]);
    expect(billing.payments).toMatchObject([{ status: 'held', refundDue: 'underpaid' }]);
    const cancel = vi.spyOn(fake, 'cancelSubscription');
    onTestFinished(() => cancel.mockRestore());
    await ok(s.client.post(`${s.base}/billing/cancel`), 202);
    expect(cancel).toHaveBeenCalledWith(subscription.id);
  });
});

describe('a subscription moved to a product we do not know', () => {
  it('keeps the plan and alerts', async () => {
    const s = await studio(t, null);
    await complete(s.client, await ok(studioCheckout(s, { planKey: 'studio_pro' }), 201));
    const before = await t.db.studioSubscription.findFirstOrThrow({
      where: { studioId: s.studioId },
    });
    alerts.mockClear();
    const moved = {
      id: before.providerSubscriptionId,
      product: 'prod_example_unknown',
      status: 'active',
      current_period_end_date: new Date(Date.now() + 30 * DAY).toISOString(),
    };
    const later = new Date(Date.now() + 60_000);
    await ok(deliver('subscription.update', moved, later) as Promise<Reply>);
    expect(raised()).toEqual([
      `Subscription ${before.providerSubscriptionId} moved to an unknown product`,
    ]);
    const after = await t.db.studioSubscription.findUniqueOrThrow({ where: { id: before.id } });
    expect(after).toMatchObject({
      planKey: 'studio_pro',
      interval: before.interval,
      currency: before.currency,
      status: 'active',
    });
    expect((await studioBilling(s)).subscriptions).toMatchObject([
      { planKey: 'studio_pro', status: 'active', active: true },
    ]);
  });
});

describe('a studio with more than one subscription', () => {
  it('is prevented while the first page is open', async () => {
    // Only the owner pays, and their clicks sometimes run one after another, so the first page
    // is opened by parallel clicks on several new studios.
    for (let round = 0; round < 4; round += 1) {
      const s = await studio(t, null);
      const clicks = () =>
        Promise.all([1, 2, 3, 4].map(() => studioCheckout(s, { planKey: 'studio_start' })));
      const opened = await clicks();
      expect(opened.map((r) => r.status)).toEqual([201, 201, 201, 201]);
      const first = opened[0]!.body;
      expect(new Set(opened.map((r) => r.body.url))).toEqual(new Set([first.url]));
      const second = await studioCheckout(s, { planKey: 'studio_pro' });
      expect([second.status, details(second).reason]).toEqual([409, 'checkout_open']);
      const again = await clicks();
      expect(new Set(again.map((r) => r.body.url))).toEqual(new Set([first.url]));
      expect(await pendingOf({ studioId: s.studioId })).toBe(1);
    }
  });

  it('shows and cancels every one of them, and reports the surplus payment', async () => {
    const s = await studio(t, null);
    const first = await ok(studioCheckout(s, { planKey: 'studio_start' }), 201);
    const second = await ok(studioCheckout(s, { planKey: 'studio_pro', replace: true }), 201);
    await complete(s.client, first);
    await complete(s.client, second);
    expect(raised().length).toBeGreaterThan(0);

    const billing = await studioBilling(s);
    expect(billing.subscriptions.map((x) => [x.planKey, x.status]).sort()).toEqual([
      ['studio_pro', 'active'],
      ['studio_start', 'active'],
    ]);
    expect(billing.payments.filter((p) => p.refundDue === 'duplicate')).toHaveLength(1);
    const change = await s.client.post(`${s.base}/billing/change-plan`, {
      planKey: 'studio_brand',
    });
    expect(details(change).reason).toBe('multiple_subscriptions');

    await ok(s.client.post(`${s.base}/billing/cancel`), 202);
    expect((await studioBilling(s)).subscriptions.map((x) => x.status)).toEqual([
      'scheduled_cancel',
      'scheduled_cancel',
    ]);
  });
});

describe('what only reconciliation may undo', () => {
  it('brings back a subscription that an event wrongly cancelled', async () => {
    const s = await studio(t, null);
    const dto = await ok(studioCheckout(s, { planKey: 'studio_start' }), 201);
    await complete(s.client, dto);
    const row = await t.db.studioSubscription.findFirstOrThrow({
      where: { studioId: s.studioId },
    });
    await ok(
      deliver('subscription.canceled', {
        id: row.providerSubscriptionId,
        status: 'canceled',
        metadata: { requestId: dto.requestId, studioId: s.studioId },
      }) as Promise<Reply>,
    );
    expect((await studioBilling(s)).subscription!.status).toBe('canceled');
    await reconcile();
    expect((await studioBilling(s)).subscription).toMatchObject({
      status: 'active',
      active: true,
      canceledAt: null,
    });
  });
});

describe('stored provider events', () => {
  it('lose their contents after ninety days', async () => {
    const f = await buyer();
    await complete(f.client, await start(f));
    await reconcile(new Date(Date.now() + 91 * DAY));
    const stored = await t.db.webhookEvent.findMany();
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((e) => JSON.stringify(e.payload) === '{}')).toBe(true);
  });

  it('report a disputed subscription charge to the operator', async () => {
    const s = await studio(t, null);
    const dto = await ok(studioCheckout(s, { planKey: 'studio_start' }), 201);
    await complete(s.client, dto);
    alerts.mockClear();
    await emit(s.client, { type: 'dispute.created', requestId: dto.requestId });
    expect(raised().join()).toContain('disputed');
  });

  it('are refused with 401 when the signature is wrong', async () => {
    const body = JSON.stringify({ id: 'x', eventType: 'x', created_at: 1, object: {} });
    const reply = await t.client({ origin: null }).request('POST', '/billing/webhooks/fake', body, {
      'creem-signature': signBody(body, 'wrong'),
      'content-type': 'application/json',
    });
    expect(reply.status).toBe(401);
  });
});

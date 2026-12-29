/** Who gets what they paid for, what stays blocked, and what the operator can settle. */
import type { CheckoutDto, StudioBillingDto, WeddingBillingDto } from '@wp/core/contracts/billing';
import type { AccountPrivacyDto } from '@wp/core/contracts/privacy';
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
import type { ErrorReporter } from '../../src/providers/sentry.js';
import { couple, ok, type Fixture } from './fixtures.js';
import { startTestApp, type Reply, type TestApp } from './harness.js';
import { studio, type Studio } from './studio-fixtures.js';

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
/** The seeded price of the Full plan in USD. */
const PRICE = 3900;
let serial = 0;
const buyer = () => {
  serial += 1;
  return couple(t, `rules${serial}@example.test`);
};
const raised = () => alerts.mock.calls.map(([error]) => (error as Error).message);

const checkout = (f: Fixture, body: object = {}) =>
  f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, body);
const start = (f: Fixture, body: object = {}) => ok(checkout(f, body), 201);
const billingOf = (f: Fixture) => ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`));
const studioCheckout = (s: Studio, body: object) =>
  s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, body);
const studioBilling = (s: Studio) => ok(s.client.get<StudioBillingDto>(`${s.base}/billing`));
const blockers = async (s: Studio) =>
  (await ok(s.client.get<AccountPrivacyDto>('/privacy/account'))).blockers.map((b) => b.reason);
const paymentOf = (requestId: string) => t.db.payment.findUniqueOrThrow({ where: { requestId } });
const pageOf = async (requestId: string) => (await paymentOf(requestId)).providerCheckoutId;

const priceOf = (amountMinor: number) =>
  t.db.planPrice.updateMany({
    where: { planKey: 'couple_full', currency: 'USD' },
    data: { amountMinor },
  });
const changePrice = async (amountMinor: number) => {
  await priceOf(amountMinor);
  onTestFinished(async () => void (await priceOf(PRICE)));
};

const deliver = async (type: string, object: object, occurredAt = new Date()) => {
  const { rawBody, headers } = fake.sign(type, object, undefined, occurredAt);
  await ok(
    t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
      ...headers,
      'content-type': 'application/json',
    }) as Promise<Reply>,
  );
};

/** `checkout.completed` as the provider would send it, with the given money facts. */
async function paid(requestId: string, order: object, extra: object = {}) {
  const payment = await paymentOf(requestId);
  await deliver('checkout.completed', {
    id: payment.providerCheckoutId,
    request_id: requestId,
    status: 'completed',
    product: { id: payment.providerProductId },
    order: { id: `ord_${requestId}`, ...order },
    metadata: { requestId },
    ...extra,
  });
}

const refund = async (requestId: string, dispute = false) => {
  const read = vi.spyOn(fake, 'getCheckout').mockResolvedValueOnce({
    id: await pageOf(requestId),
    status: 'completed',
    order: { id: 'ord_' + requestId, transaction: 'tran_' + requestId },
  });
  onTestFinished(() => read.mockRestore());
  const charges = vi.spyOn(fake, 'transactions').mockResolvedValue([
    {
      id: 'tran_' + requestId,
      order: 'ord_' + requestId,
      amount_paid: 100,
      refunded_amount: 100,
      status: dispute ? 'chargeback' : 'refunded',
    },
  ]);
  onTestFinished(() => charges.mockRestore());
  return deliver(dispute ? 'dispute.created' : 'refund.created', {
    id: `ref_${requestId}`,
    refund_amount: 10_000_000,
    refund_currency: 'USD',
    order: `ord_${requestId}`,
  });
};

describe('the money rule', () => {
  const full = { amount: PRICE, currency: 'USD' };

  it.each<[string, number, object]>([
    ['the price was lowered while the page was open', 3100, { amount: 3100, currency: 'USD' }],
    ['the price was raised after the order', 4900, full],
    [
      'tax is included in the price',
      PRICE,
      { amount: 3171, currency: 'USD', tax_amount: 729, amount_paid: PRICE },
    ],
    [
      'tax is added on top',
      PRICE,
      { amount: PRICE, currency: 'USD', tax_amount: 897, amount_paid: 4797 },
    ],
    [
      'the buyer is exempt from the included tax',
      PRICE,
      { amount: 3171, currency: 'USD', tax_amount: 0, amount_paid: 3171 },
    ],
  ])('grants when %s', async (_case, current, order) => {
    const f = await buyer();
    const { requestId } = await start(f);
    await changePrice(current);
    await paid(requestId, order);
    const { plan, payments } = await billingOf(f);
    expect([plan.key, payments[0]!.status, payments[0]!.refundDue]).toEqual([
      'couple_full',
      'paid',
      null,
    ]);
  });

  it.each<[string, object, object, string]>([
    ['a discount we did not issue', { ...full, discount_amount: 500 }, {}, 'underpaid'],
    ['another currency', { amount: PRICE, currency: 'EUR' }, {}, 'currency'],
    ['another product', full, { product: 'prod_fake.couple_full.EUR.once' }, 'product'],
    ['no amounts', {}, {}, 'unverified'],
    ['a small sum without tax', { amount: 100, currency: 'USD', tax_amount: 0 }, {}, 'underpaid'],
    ['a net sum and no word about tax', { amount: 3171, currency: 'USD' }, {}, 'underpaid'],
  ])('holds and reports %s', async (_case, order, extra, why) => {
    const f = await buyer();
    const { requestId } = await start(f);
    await paid(requestId, order, extra);
    const { plan, payments, heldPayment } = await billingOf(f);
    expect(plan.key).toBe('couple_free');
    expect(payments).toMatchObject([{ status: 'held', refundDue: why }]);
    // The couple is told before being offered to pay again.
    expect(heldPayment).toMatchObject({ requestId, status: 'held' });
    expect(raised().join()).toContain(why);
  });

  it('reopens the page when its price changed', async () => {
    const f = await buyer();
    const first = await start(f);
    await changePrice(3100);
    const second = await start(f);
    expect(second.requestId).not.toBe(first.requestId);
    expect((await paymentOf(second.requestId)).amountMinor).toBe(3100);
  });

  it('judges a purchase rebuilt after a restore by what was ordered', async () => {
    const f = await buyer();
    const spy = vi.spyOn(fake, 'createCheckout');
    onTestFinished(() => spy.mockRestore());
    const { requestId } = await start(f);
    const { metadata, productId } = spy.mock.calls[0]![0];
    const { providerCheckoutId } = await paymentOf(requestId);
    await t.db.payment.delete({ where: { requestId } });
    await changePrice(4900);
    await deliver('checkout.completed', {
      id: providerCheckoutId,
      request_id: requestId,
      product: productId,
      order: { id: `ord_${requestId}`, ...full },
      metadata,
    });
    expect((await billingOf(f)).plan.key).toBe('couple_full');
    expect((await paymentOf(requestId)).amountMinor).toBe(PRICE);
  });

  it('keeps a purchase of a product no longer sold for the operator', async () => {
    const f = await buyer();
    const spy = vi.spyOn(fake, 'createCheckout');
    onTestFinished(() => spy.mockRestore());
    const { requestId } = await start(f);
    const { metadata } = spy.mock.calls[0]![0];
    const { providerCheckoutId } = await paymentOf(requestId);
    await t.db.payment.delete({ where: { requestId } });
    await deliver('checkout.completed', {
      id: providerCheckoutId,
      request_id: requestId,
      product: 'prod_gone',
      order: { id: `ord_${requestId}`, ...full },
      metadata,
    });
    expect((await billingOf(f)).payments).toMatchObject([{ status: 'held', refundDue: 'product' }]);
  });
});

/** A studio whose first payment is not accepted, with the subscription events around it. */
async function heldStudio() {
  const s = await studio(t, null);
  const { requestId } = await ok(studioCheckout(s, { planKey: 'studio_start' }), 201);
  const { providerProductId } = await paymentOf(requestId);
  const subscription = {
    id: `sub_held_${requestId}`,
    product: providerProductId,
    status: 'active',
    current_period_end_date: new Date(Date.now() + 30 * DAY).toISOString(),
    metadata: { requestId, studioId: s.studioId },
  };
  await paid(requestId, { amount: 100, currency: 'USD' }, { subscription });
  return { s, requestId, subscription };
}

describe('a subscription whose first payment is held', () => {
  it('stays held through events that carry no metadata', async () => {
    const { s, subscription } = await heldStudio();
    const { metadata: _, ...bare } = subscription;
    await deliver('subscription.paid', bare);
    expect((await studioBilling(s)).subscriptions).toMatchObject([
      { status: 'incomplete', active: false },
    ]);
  });

  it('blocks another purchase and deletion while it renews, and warns', async () => {
    const { s, requestId } = await heldStudio();
    expect((await studioBilling(s)).heldPayment).toMatchObject({ requestId });
    const again = await studioCheckout(s, { planKey: 'studio_pro' });
    expect(again.status).toBe(409);
    expect(await blockers(s)).toEqual(['subscription']);
  });

  it.each(['refund', 'dispute'])('is closed by a %s, here and at the provider', async (kind) => {
    const { s, requestId, subscription } = await heldStudio();
    const cancel = vi.spyOn(fake, 'cancelSubscription').mockResolvedValue();
    onTestFinished(() => cancel.mockRestore());
    await refund(requestId, kind === 'dispute');
    expect((await paymentOf(requestId)).status).toBe(kind === 'dispute' ? 'disputed' : 'refunded');
    expect(cancel).toHaveBeenCalledWith(subscription.id);
    // Until the provider confirms, a late event must not bring it back.
    await deliver('subscription.paid', subscription);
    const billing = await studioBilling(s);
    expect([billing.subscriptions, billing.heldPayment]).toEqual([[], null]);
    expect(billing.subscription).toMatchObject({ status: 'canceled', active: false });
    expect(await blockers(s)).toEqual([]);
    await ok(studioCheckout(s, { planKey: 'studio_pro' }), 201);
  });

  it('asks the operator to cancel what the provider would not', async () => {
    const { requestId, subscription } = await heldStudio();
    const cancel = vi.spyOn(fake, 'cancelSubscription').mockRejectedValue(new Error('down'));
    onTestFinished(() => cancel.mockRestore());
    alerts.mockClear();
    await refund(requestId);
    expect((await paymentOf(requestId)).status).toBe('refunded');
    expect(raised().join()).toContain('by hand');
    const list = vi.spyOn(fake, 'listSubscriptions').mockResolvedValue([subscription]);
    onTestFinished(() => list.mockRestore());
    for (let i = 0; i < 2; i++) await t.app.get(Reconciliation).run(new Date());
    expect(cancel).toHaveBeenCalledTimes(3);
    expect(raised().filter((m) => m.includes('by hand'))).toHaveLength(1);
    expect(raised().filter((m) => m.includes('still charged'))).toHaveLength(1);
  });
});

describe('a first charge that failed', () => {
  it('does not stand in the way of cancelling the subscription bought next', async () => {
    const s = await studio(t, null);
    const { requestId } = await ok(studioCheckout(s, { planKey: 'studio_start' }), 201);
    await ok(s.client.post(`/billing/fake/checkouts/${await pageOf(requestId)}/complete`));
    await t.db.studioSubscription.create({
      data: {
        studioId: s.studioId,
        planKey: 'studio_start',
        interval: 'month',
        currency: 'USD',
        status: 'incomplete',
        provider: 'fake',
        providerSubscriptionId: `sub_dead_${requestId}`,
      },
    });
    const real = fake.cancelSubscription.bind(fake);
    const cancel = vi
      .spyOn(fake, 'cancelSubscription')
      .mockImplementation((id) =>
        id.startsWith('sub_dead_') ? Promise.reject(new Error('refused')) : real(id),
      );
    onTestFinished(() => cancel.mockRestore());
    await ok(s.client.post(`${s.base}/billing/change-plan`, { planKey: 'studio_pro' }), 202);
    await ok(s.client.post(`${s.base}/billing/cancel`), 202);
    expect((await studioBilling(s)).subscription).toMatchObject({ status: 'scheduled_cancel' });
  });

  it('blocks neither another purchase nor the deletion of the account', async () => {
    const s = await studio(t, null);
    const { requestId } = await ok(studioCheckout(s, { planKey: 'studio_start' }), 201);
    await t.db.payment.update({ where: { requestId }, data: { status: 'failed' } });
    await deliver('subscription.update', {
      id: `sub_failed_${requestId}`,
      product: (await paymentOf(requestId)).providerProductId,
      status: 'incomplete',
      metadata: { requestId, studioId: s.studioId },
    });
    expect(await blockers(s)).toEqual([]);
    await ok(studioCheckout(s, { planKey: 'studio_pro' }), 201);
  });
});

describe('surplus subscriptions', () => {
  it('reports the next one although an older duplicate was never refunded', async () => {
    const s = await studio(t, null);
    const bought = async (planKey: string) => {
      const dto = await ok(studioCheckout(s, { planKey, replace: true }), 201);
      return dto;
    };
    const pay = (dto: CheckoutDto) =>
      ok(s.client.post(`/billing/fake/checkouts/${dto.url.split('/').pop()}/complete`));
    // Three pages opened before anything was paid.
    const [a, b, c] = [
      await bought('studio_start'),
      await bought('studio_pro'),
      await bought('studio_brand'),
    ];
    await pay(a);
    await pay(b);
    // The first subscription ends; the duplicate is left running and unrefunded.
    await ok(
      s.client.post('/billing/fake/events', {
        type: 'subscription.canceled',
        requestId: a.requestId,
      }),
    );
    await pay(c);
    expect((await paymentOf(b.requestId)).refundDue).toBe('duplicate');
    expect((await paymentOf(c.requestId)).refundDue).toBe('duplicate');
  });
});

describe('replacing the open page', () => {
  it('opens a new one at the same price too', async () => {
    const f = await buyer();
    const first = await start(f);
    const second = await start(f, { replace: true });
    expect(second.requestId).not.toBe(first.requestId);
    expect(second.url).not.toBe(first.url);
    expect(await t.db.payment.count({ where: { weddingId: f.weddingId, status: 'pending' } })).toBe(
      1,
    );
  });
});

describe('the database', () => {
  it('keeps one open purchase even for a release that does not give up the older one', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    const { id: _id, createdAt: _c, updatedAt: _u, ...copy } = await paymentOf(requestId);
    await t.db.payment.create({
      data: { ...copy, requestId: `old-${requestId}`, providerCheckoutId: null },
    });
    const rows = await t.db.payment.findMany({
      where: { weddingId: f.weddingId },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((p) => p.status)).toEqual(['failed', 'pending']);
    await expect(
      t.db.payment.update({ where: { requestId }, data: { status: 'pending' } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});

describe('reconciliation', () => {
  it('does not revive a refunded held subscription', async () => {
    const { s, requestId, subscription } = await heldStudio();
    const cancel = vi.spyOn(fake, 'cancelSubscription').mockResolvedValue();
    const list = vi.spyOn(fake, 'listSubscriptions').mockResolvedValue([subscription]);
    const immediate = vi.spyOn(fake, 'cancelImmediately');
    const charges = vi.spyOn(fake, 'transactionPage');
    onTestFinished(() => {
      charges.mockRestore();
      immediate.mockRestore();
      cancel.mockRestore();
      list.mockRestore();
    });
    await refund(requestId);
    alerts.mockClear();
    await t.app.get(Reconciliation).run(new Date());
    expect((await studioBilling(s)).subscriptions).toEqual([]);
    expect(raised().join()).toContain('still charged');
    expect(cancel).toHaveBeenCalledWith(subscription.id);
    expect(immediate).not.toHaveBeenCalled();
    expect(charges.mock.calls.some(([filter]) => 'customer_id' in filter)).toBe(false);
  });
});

describe('the operator accepting a held payment', () => {
  const accept = (reference: string) => t.app.get(Reconciliation).accept(reference);
  const full = { amount: PRICE, currency: 'USD' };

  it('grants what was bought, once', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    await paid(requestId, { ...full, discount_amount: 500 });
    expect(await accept(requestId)).toMatchObject({ started: true });
    const { plan, payments, heldPayment } = await billingOf(f);
    expect([plan.key, payments[0]!.status, heldPayment]).toEqual(['couple_full', 'paid', null]);
    await expect(accept(requestId)).rejects.toThrow('Only a held payment');
    await expect(accept('nothing')).rejects.toThrow('No such payment');
  });

  it('starts a held subscription', async () => {
    const { s, requestId, subscription } = await heldStudio();
    const list = vi.spyOn(fake, 'listSubscriptions').mockResolvedValue([subscription]);
    onTestFinished(() => list.mockRestore());
    expect(await accept((await paymentOf(requestId)).id)).toMatchObject({ started: true });
    expect((await studioBilling(s)).subscription).toMatchObject({ status: 'active', active: true });
  });

  it('says so when the provider cannot be asked', async () => {
    const { requestId } = await heldStudio();
    const list = vi.spyOn(fake, 'listSubscriptions').mockRejectedValue(new Error('down'));
    onTestFinished(() => list.mockRestore());
    expect(await accept(requestId)).toMatchObject({ started: false });
  });
});

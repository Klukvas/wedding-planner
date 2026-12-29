/** Money: purchases and subscriptions change only through signed provider events. */
import type {
  CheckoutDto,
  FakeEventInput,
  PricingDto,
  StudioBillingDto,
  WeddingBillingDto,
} from '@wp/core/contracts/billing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Reconciliation } from '../../src/modules/billing/reconcile.js';
import { FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
import { couple, ok, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type Client, type Reply, type TestApp } from './harness.js';
import { studio, type Studio } from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let serial = 0;

const reconcile = () => t.app.get(Reconciliation).run(new Date());
const reason = (reply: Reply) =>
  (reply.body as { error: { details?: { reason?: string } } }).error.details?.reason;

const buyer = () => {
  serial += 1;
  return couple(t, `billing${serial}@example.test`);
};

const checkoutId = (dto: CheckoutDto) => dto.url.slice(dto.url.lastIndexOf('/') + 1);

const complete = (client: Client, dto: CheckoutDto) =>
  ok(client.post<{ status: string }>(`/billing/fake/checkouts/${checkoutId(dto)}/complete`));

const start = (f: Fixture, body: object = {}) =>
  ok(f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, body), 201);

const billingOf = (f: Fixture) => ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`));
const planOf = async (f: Fixture) => (await billingOf(f)).plan.key;

const emit = (client: Client, input: Partial<FakeEventInput> & { requestId: string }) =>
  ok(client.post<{ status: string }>('/billing/fake/events', input));

const paymentOf = (requestId: string) => t.db.payment.findUniqueOrThrow({ where: { requestId } });

const at = (offset: number) => new Date(Date.now() + offset).toISOString();

describe('the price list', () => {
  const prices = (query = '') => ok(t.client().get<PricingDto>(`/billing/prices${query}`));

  it('opens in dollars whatever the wedding currency or the language', async () => {
    const currencies = await Promise.all(
      [
        '',
        '?locale=uk',
        '?locale=pl',
        '?weddingCurrency=PLN&locale=uk',
        '?weddingCurrency=EUR&locale=en',
        '?currency=UAH&weddingCurrency=UAH',
      ].map(async (query) => (await prices(query)).currency),
    );
    expect(currencies).toEqual(['USD', 'USD', 'USD', 'USD', 'USD', 'USD']);
  });

  it('sells the full plan for $39 everywhere and studio plans monthly only', async () => {
    const { plans, annualBilling, currencies } = await prices();
    expect(currencies).toEqual(['USD']);
    const full = plans.find((p) => p.key === 'couple_full')!;
    expect(full.prices.map((p) => [p.currency, p.amountMinor])).toEqual([['USD', 3900]]);
    expect(annualBilling).toBe(false);
    expect(plans.flatMap((p) => p.prices).some((p) => p.interval === 'year')).toBe(false);
    expect(plans.find((p) => p.key === 'couple_free')!.prices).toEqual([]);
  });
});

describe('the couple buying the full plan', () => {
  it('gets it from the webhook, never from the return page', async () => {
    const f = await buyer();
    const dto = await start(f);
    expect(await paymentOf(dto.requestId)).toMatchObject({
      status: 'pending',
      currency: 'USD',
      amountMinor: 3900,
    });
    // The buyer is back from the payment page before the provider has said anything.
    expect(await planOf(f)).toBe('couple_free');
    // A second click opens the same page.
    expect(await start(f)).toEqual(dto);

    expect((await complete(f.client, dto)).status).toBe('processed');
    const billing = await billingOf(f);
    expect(billing).toMatchObject({
      plan: { key: 'couple_full', source: 'purchase' },
      purchasable: false,
      unavailableReason: 'already_purchased',
    });
    expect(billing.payments).toMatchObject([{ requestId: dto.requestId, status: 'paid' }]);
    const again = await f.client.post(`${f.base}/billing/checkout`, {});
    expect([errorCode(again), reason(again)]).toEqual(['conflict', 'already_purchased']);
  });

  it('counts a redelivery and a resend with a new id once', async () => {
    const f = await buyer();
    const { requestId } = await start(f, { currency: 'USD' });
    const event = { type: 'checkout.completed', requestId, eventId: 'evt_first' } as const;
    expect((await emit(f.client, event)).status).toBe('processed');
    expect((await emit(f.client, event)).status).toBe('duplicate');
    const paid = await paymentOf(requestId);
    expect((await emit(f.client, { ...event, eventId: 'evt_resent' })).status).toBe('processed');
    expect((await paymentOf(requestId)).paidAt).toEqual(paid.paidAt);
    expect(
      await t.db.activityLog.count({ where: { weddingId: f.weddingId, action: 'billing.paid' } }),
    ).toBe(1);
  });

  it('keeps no buyer details with the stored events', async () => {
    const stored = await t.db.webhookEvent.findMany();
    expect(stored.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored.map((e) => e.payload))).not.toContain('@example.test');
  });

  it('loses it on a full refund, keeps it on a partial one', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    await emit(f.client, { type: 'checkout.completed', requestId });
    await emit(f.client, { type: 'refund.created', requestId, refundAmountMinor: 100 });
    expect(await planOf(f)).toBe('couple_full');
    await emit(f.client, { type: 'refund.created', requestId });
    expect(await planOf(f)).toBe('couple_free');
    expect(await paymentOf(requestId)).toMatchObject({ status: 'refunded' });
    // It can be bought again.
    expect((await start(f)).requestId).not.toBe(requestId);
  });

  it('stays refunded when the refund overtakes the payment', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    await emit(f.client, { type: 'refund.created', requestId });
    await emit(f.client, { type: 'checkout.completed', requestId, occurredAt: at(-HOUR) });
    expect(await paymentOf(requestId)).toMatchObject({ status: 'refunded' });
    expect(await planOf(f)).toBe('couple_free');
  });

  it('loses it on a dispute', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    await emit(f.client, { type: 'checkout.completed', requestId });
    await emit(f.client, { type: 'dispute.created', requestId });
    expect(await paymentOf(requestId)).toMatchObject({ status: 'disputed' });
    expect(await planOf(f)).toBe('couple_free');
  });

  it('is billed to nobody but the buyer, and only the couple may start', async () => {
    const f = await buyer();
    const other = await buyer();
    const { requestId } = await start(f);
    const reply = await other.client.post('/billing/fake/events', {
      type: 'checkout.completed',
      requestId,
    });
    expect(errorCode(reply)).toBe('not_found');
    expect(errorCode(await other.client.post(`${f.base}/billing/checkout`, {}))).toBe('not_found');
  });
});

const subscribe = async (s: Studio, planKey = 'studio_start') => {
  const dto = await ok(s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, { planKey }), 201);
  await complete(s.client, dto);
  return dto.requestId;
};

const studioBilling = (s: Studio) => ok(s.client.get<StudioBillingDto>(`${s.base}/billing`));
const subscriptionOf = async (s: Studio) => (await studioBilling(s)).subscription!;

const row = (requestId: string) =>
  t.db.studioSubscription.findFirstOrThrow({
    where: { providerSubscriptionId: `sub_fake_${requestId}` },
  });

describe('a studio subscription', () => {
  it('activates, renews, survives a failed payment for the grace days and ends', async () => {
    const s = await studio(t, null);
    const requestId = await subscribe(s);
    expect(await subscriptionOf(s)).toMatchObject({
      planKey: 'studio_start',
      status: 'active',
      active: true,
    });
    const first = (await row(requestId)).currentPeriodEnd!;

    await emit(s.client, { type: 'subscription.paid', requestId });
    const renewed = (await row(requestId)).currentPeriodEnd!;
    expect(renewed.getTime()).toBeGreaterThan(first.getTime() + 27 * DAY);

    await emit(s.client, { type: 'subscription.past_due', requestId });
    expect(await subscriptionOf(s)).toMatchObject({ status: 'past_due', active: true });
    // The same state a week after the period ran out no longer grants anything.
    await t.db.studioSubscription.updateMany({
      where: { studioId: s.studioId },
      data: { currentPeriodEnd: new Date(Date.now() - 8 * DAY) },
    });
    expect((await subscriptionOf(s)).active).toBe(false);

    await emit(s.client, { type: 'subscription.expired', requestId });
    expect(await subscriptionOf(s)).toMatchObject({ status: 'expired', active: false });
  });

  it('ignores older events and a resent copy after cancellation', async () => {
    const s = await studio(t, null);
    const requestId = await subscribe(s);
    await emit(s.client, { type: 'subscription.canceled', requestId });
    await emit(s.client, { type: 'subscription.active', requestId, occurredAt: at(-DAY) });
    expect((await subscriptionOf(s)).status).toBe('canceled');
    // A manual resend gets a new id and time.
    await emit(s.client, { type: 'subscription.active', requestId, occurredAt: at(HOUR) });
    await emit(s.client, { type: 'checkout.completed', requestId, eventId: 'evt_resend_studio' });
    expect((await subscriptionOf(s)).status).toBe('canceled');
  });

  it('cancels with the paid period and changes plan, through events only', async () => {
    const s = await studio(t, null);
    await subscribe(s);
    const again = await s.client.post(`${s.base}/billing/checkout`, { planKey: 'studio_pro' });
    expect([errorCode(again), reason(again)]).toEqual(['conflict', 'already_subscribed']);

    await ok(s.client.post(`${s.base}/billing/change-plan`, { planKey: 'studio_brand' }), 202);
    expect((await subscriptionOf(s)).planKey).toBe('studio_brand');

    await ok(s.client.post(`${s.base}/billing/cancel`), 202);
    expect(await subscriptionOf(s)).toMatchObject({ status: 'scheduled_cancel', active: true });
    const portal = await ok(s.client.post<{ url: string }>(`${s.base}/billing/portal`));
    expect(portal.url).toContain(t.config.webOrigin);
  });

  it('offers yearly billing only behind its flag', async () => {
    const s = await studio(t, null);
    const reply = await s.client.post(`${s.base}/billing/checkout`, {
      planKey: 'studio_pro',
      interval: 'year',
    });
    expect(errorCode(reply)).toBe('feature_unavailable');
  });
});

describe('certificates for studio subdomains', () => {
  it('are requested only for names that exist', async () => {
    const s = await studio(t);
    await ok(s.client.patch(`${s.base}/brand`, { subdomain: 'kvity-tls' }));
    const check = (host: string) =>
      t.client({ origin: null }).get(`/billing/tls-check?domain=${host}`);
    const { domain } = t.config.brand;
    expect((await check(`kvity-tls.${domain}`)).status).toBe(200);
    // The test domain is a local one, so its www is refused too (tls-check.test.ts).
    const hosts = [`nobody.${domain}`, `a.kvity-tls.${domain}`, 'kvity-tls.example.com'];
    for (const host of [...hosts, `www.${domain}`]) {
      expect([host, (await check(host)).status]).toEqual([host, 404]);
    }
  });
});

describe('the daily reconciliation', () => {
  it('makes up for a lost completion and a lost refund', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    await emit(f.client, { type: 'checkout.completed', requestId, deliver: false });
    expect(await planOf(f)).toBe('couple_free');
    await reconcile();
    expect(await planOf(f)).toBe('couple_full');

    await emit(f.client, { type: 'refund.created', requestId, deliver: false });
    expect(await planOf(f)).toBe('couple_full');
    await reconcile();
    expect(await planOf(f)).toBe('couple_free');
  });

  it('repairs a subscription state and marks when it was checked', async () => {
    const s = await studio(t, null);
    const requestId = await subscribe(s);
    await emit(s.client, { type: 'subscription.canceled', requestId, deliver: false });
    expect((await subscriptionOf(s)).status).toBe('active');
    await reconcile();
    expect(await row(requestId)).toMatchObject({ status: 'canceled' });
    expect((await row(requestId)).reconciledAt).not.toBeNull();
  });

  it('gives up on checkouts abandoned for a week', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    await t.db.payment.update({
      where: { requestId },
      data: { createdAt: new Date(Date.now() - 8 * DAY) },
    });
    await reconcile();
    expect(await paymentOf(requestId)).toMatchObject({ status: 'failed' });
    // Paying late still counts.
    await complete(f.client, {
      requestId,
      url: `/${(await paymentOf(requestId)).providerCheckoutId}`,
    });
    expect(await planOf(f)).toBe('couple_full');
  });

  it('reads the same list from the provider as the webhooks describe', async () => {
    const fake = t.app.get<FakePayments>(PAYMENTS);
    expect((await fake.listSubscriptions()).length).toBeGreaterThan(0);
    expect((await fake.listTransactions(1000)).length).toBeGreaterThan(0);
  });
});

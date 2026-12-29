/** Money: purchases and subscriptions change only through signed provider events. */
import type {
  CheckoutDto,
  FakeEventInput,
  PricingDto,
  StudioBillingDto,
  WeddingBillingDto,
} from '@wp/core/contracts/billing';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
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

  it('settles an early refund after checkout has judged the payment', async () => {
    const f = await buyer();
    const { requestId } = await start(f);
    await emit(f.client, { type: 'refund.created', requestId });
    expect((await paymentOf(requestId)).status).toBe('pending');
    await emit(f.client, { type: 'checkout.completed', requestId, occurredAt: at(-HOUR) });
    expect((await paymentOf(requestId)).status).toBe('paid');
    await reconcile();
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
    expect((await fake.transactions()).length).toBeGreaterThan(0);
  });
});

describe('the stand-in provider’s charges', () => {
  function afterAnHour() {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR });
    onTestFinished(() => {
      vi.useRealTimers();
    });
  }

  it('scopes charges to one customer and ends once on duplicate refund delivery', async () => {
    const s = await studio(t, null);
    const requestId = await subscribe(s);
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const sub = await fake.getSubscription(`sub_fake_${requestId}`);
    expect(sub.updated_at).toBe(sub.current_period_start_date);
    expect((await fake.transactionPage({ customer_id: sub.customer }, 1)).items).toMatchObject([
      { id: `tran_fake_${requestId}`, customer: sub.customer, subscription: sub.id },
    ]);
    await expect(fake.getSubscription('missing')).rejects.toMatchObject({ code: 'not_found' });
    await expect(fake.cancelImmediately('missing')).rejects.toMatchObject({ code: 'not_found' });
    const cancel = vi.spyOn(fake, 'cancelImmediately');
    onTestFinished(() => cancel.mockRestore());
    afterAnHour();
    const event = { type: 'refund.created', requestId, eventId: 'evt_studio_duplicate' } as const;
    expect((await emit(s.client, event)).status).toBe('processed');
    expect((await emit(s.client, event)).status).toBe('duplicate');
    await reconcile();
    expect(await fake.getSubscription(sub.id)).toMatchObject({
      status: 'canceled',
      customer: sub.customer,
    });
    expect(cancel).toHaveBeenCalledExactlyOnceWith(sub.id);
    expect((await subscriptionOf(s)).active).toBe(false);
  });

  it.each(['subscription.paid', 'refund.created'])(
    'replays %s without changing the provider twice',
    async (type) => {
      const s = await studio(t, null);
      const requestId = await subscribe(s);
      const fake = t.app.get<FakePayments>(PAYMENTS);
      const sub = await fake.getSubscription('sub_fake_' + requestId);
      const input = {
        type,
        requestId,
        eventId: 'evt_' + requestId,
        occurredAt: new Date(),
        refundAmountMinor: 500,
      };
      const first = await fake.emit(input);
      const state = await fake.getSubscription(sub.id);
      const page = await fake.transactionPage({ customer_id: sub.customer }, 1);
      expect(page.items).toHaveLength(type === 'subscription.paid' ? 2 : 1);
      if (type === 'refund.created') expect(page.items[0]!.refunded_amount).toBe(500);
      expect(await fake.emit(input)).toEqual(first);
      expect(await fake.getSubscription(sub.id)).toEqual(state);
      expect(await fake.transactionPage({ customer_id: sub.customer }, 1)).toEqual(page);
      const next = { ...input, eventId: 'evt_next_' + requestId };
      const [a, b] = await Promise.all([fake.emit(next), fake.emit(next)]);
      expect(a).toEqual(b);
      const charges = (await fake.transactionPage({ customer_id: sub.customer }, 1)).items;
      if (type === 'subscription.paid') expect(charges).toHaveLength(3);
      else expect(charges[0]!.refunded_amount).toBe(1000);
      expect(await fake.emit(input)).toEqual(first);
      expect((await fake.transactionPage({ customer_id: sub.customer }, 1)).items).toEqual(charges);
    },
  );

  it('settles a fully refunded legacy subscription with only an order-keyed transaction', async () => {
    const s = await studio(t, null);
    const requestId = await subscribe(s);
    const payment = await paymentOf(requestId);
    const checkoutKey = 'fake-completed:' + payment.providerCheckoutId;
    const checkout = JSON.parse((await t.redis.get(checkoutKey))!);
    delete checkout.order.transaction;
    delete checkout.subscription.last_transaction_id;
    const { id: sub } = checkout.subscription;
    const id = 'tran_fake_' + requestId;
    const order = 'ord_fake_' + requestId;
    const charge = {
      id,
      order,
      status: 'refunded',
      amount: 2500,
      amount_paid: 2500,
      refunded_amount: 2500,
      currency: 'USD',
    };
    await t.redis
      .multi()
      .set(checkoutKey, JSON.stringify(checkout), 'KEEPTTL')
      .hset('fake-subscriptions', sub, JSON.stringify(checkout.subscription))
      .hdel('fake-transactions', id)
      .hset('fake-transactions', order, JSON.stringify(charge))
      .exec();
    await t.db.payment.update({ where: { requestId }, data: { providerTransactionId: null } });
    afterAnHour();
    await reconcile();
    expect(await paymentOf(requestId)).toMatchObject({
      status: 'refunded',
      providerTransactionId: id,
    });
    expect(await row(requestId)).toMatchObject({ status: 'canceled' });
    expect((await subscriptionOf(s)).active).toBe(false);
  });

  it('closes a refunded studio alongside a one-time payment stored under its old order key', async () => {
    const f = await buyer();
    const checkout = await start(f);
    await complete(f.client, checkout);
    const { providerTransactionId: id, providerPaymentId: order } = await paymentOf(
      checkout.requestId,
    );
    const key = 'fake-transactions';
    const stored = JSON.parse((await t.redis.hget(key, id!))!);
    delete stored.type;
    await t.redis.hdel(key, id!);
    await t.redis.hset(key, order!, JSON.stringify(stored));

    const s = await studio(t, null);
    const requestId = await subscribe(s);
    afterAnHour();
    await emit(s.client, { type: 'refund.created', requestId });
    expect((await subscriptionOf(s)).active).toBe(false);
  });

  function beforeNextWrite(work: () => Promise<unknown>) {
    const run = t.redis.eval.bind(t.redis);
    const write = vi.spyOn(t.redis, 'eval').mockImplementationOnce(async (...args) => {
      await work();
      return run(...args);
    });
    onTestFinished(() => write.mockRestore());
  }

  it('keeps immediate cancellation final across a retry, plan change and late renewal', async () => {
    const s = await studio(t, null);
    const requestId = await subscribe(s);
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const id = 'sub_fake_' + requestId;
    beforeNextWrite(() => fake.cancelImmediately(id));
    await fake.cancelSubscription(id);
    const ended = await fake.getSubscription(id);
    expect(ended.status).toBe('canceled');
    expect((await subscriptionOf(s)).status).toBe('canceled');
    await fake.changeSubscription(id, 'prod_fake.studio_pro.USD.month');
    await fake.emit({
      requestId,
      type: 'subscription.paid',
      occurredAt: new Date(Date.now() + HOUR),
    });
    await fake.cancelImmediately(id);
    expect(await fake.getSubscription(id)).toEqual(ended);
    expect((await fake.transactionPage({ customer_id: ended.customer }, 1)).items).toHaveLength(1);
  });

  it.each(['cancel', 'repeat checkout'])('keeps a racing renewal on %s', async (operation) => {
    const requestId = await subscribe(await studio(t, null));
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const id = 'sub_fake_' + requestId;
    const read = t.redis.hget.bind(t.redis);
    const race = vi.spyOn(t.redis, 'hget').mockImplementationOnce(async (...args) => {
      const snapshot = await read(...args);
      await fake.emit({ type: 'subscription.paid', requestId });
      return snapshot;
    });
    onTestFinished(() => race.mockRestore());
    if (operation === 'cancel') await fake.cancelImmediately(id);
    else await fake.emit({ type: 'checkout.completed', requestId, eventId: 'repeat_' + requestId });
    const { items } = await fake.transactionPage({ customer_id: 'cus_fake_' + requestId }, 1);
    expect(items).toHaveLength(2);
    expect(await fake.getSubscription(id)).toMatchObject({
      last_transaction_id: items.find((c) => c.sequence === 1)!.id,
      status: operation === 'cancel' ? 'canceled' : 'active',
    });
  });

  it('uses the actual charge and the new database price across plan changes', async () => {
    const s = await studio(t, null);
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const price = async (planKey: string, amountMinor: number) => {
      const {
        id,
        amountMinor: old,
        updatedAt,
      } = await t.db.planPrice.findFirstOrThrow({
        where: { planKey, currency: 'USD', interval: 'month' },
      });
      onTestFinished(async () => {
        await t.db.planPrice.update({ where: { id }, data: { amountMinor: old, updatedAt } });
      });
      await t.db.planPrice.update({ where: { id }, data: { amountMinor } });
    };
    await price('studio_brand', 6000);
    const requestId = await subscribe(s, 'studio_brand');
    await price('studio_brand', 8300);
    await price('studio_start', 2700);
    await ok(s.client.post(s.base + '/billing/change-plan', { planKey: 'studio_start' }), 202);
    afterAnHour();
    await reconcile();
    expect(await paymentOf(requestId)).toMatchObject({
      status: 'paid',
      paidAmountMinor: 6000,
      refundedAmountMinor: 3300,
    });
    expect((await subscriptionOf(s)).active).toBe(true);
    await price('studio_start', 3900);
    await fake.emit({ type: 'subscription.update', requestId, planKey: 'studio_brand' });
    await fake.emit({ type: 'subscription.paid', requestId });
    const { items } = await fake.transactionPage({ customer_id: 'cus_fake_' + requestId }, 1);
    expect(items.map((c) => c.amount_paid).sort()).toEqual([5600, 6000, 8300]);
  });

  it('adds a balance refund committed just before a downgrade writes', async () => {
    const requestId = await subscribe(await studio(t, null), 'studio_brand');
    const fake = t.app.get<FakePayments>(PAYMENTS);
    beforeNextWrite(() =>
      fake.emit({ type: 'refund.created', requestId, refundAmountMinor: 2500 }),
    );
    const downgrade = {
      type: 'subscription.update',
      planKey: 'studio_start',
      requestId,
      eventId: 'evt_downgrade',
    } as const;
    const event = await fake.emit(downgrade);
    expect(await fake.emit(downgrade)).toEqual(event);
    const { items } = await fake.transactionPage({ order_id: 'ord_fake_' + requestId }, 1);
    expect(items).toMatchObject([{ status: 'refunded', refunded_amount: 9500 }]);
  });

  it('signs only the remaining balance when a downgrade commits before the refund', async () => {
    const requestId = await subscribe(await studio(t, null), 'studio_brand');
    const fake = t.app.get<FakePayments>(PAYMENTS);
    beforeNextWrite(() =>
      fake.emit({ type: 'subscription.update', requestId, planKey: 'studio_start' }),
    );
    const event = await fake.emit({ type: 'refund.created', requestId });
    expect(fake.parseWebhook(event.rawBody, event.headers).object).toMatchObject({
      refund_amount: 2500,
      transaction: { status: 'refunded', refunded_amount: 9500 },
    });
  });

  it('uses the latest plan and charge sequence when two changes were prepared together', async () => {
    const requestId = await subscribe(await studio(t, null));
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const event = { type: 'subscription.update', requestId, occurredAt: new Date() };
    beforeNextWrite(() => fake.emit({ ...event, planKey: 'studio_pro' }));
    await fake.emit({ ...event, planKey: 'studio_brand' });
    const { items } = await fake.transactionPage({ order_id: 'ord_fake_' + requestId }, 1);
    expect(items.map((c) => [c.sequence ?? 0, c.amount_paid]).sort()).toEqual([
      [0, 2500],
      [1, 3000],
      [2, 4000],
    ]);
  });

  it.each([false, true])(
    'refunds every proration newest first in either insertion order, legacy key = %s',
    async (legacy) => {
      const s = await studio(t, null);
      const requestId = await subscribe(s);
      const { providerTransactionId: id, providerPaymentId: order } = await paymentOf(requestId);
      const key = 'fake-transactions';
      if (legacy) {
        const original = JSON.parse((await t.redis.hget(key, id!))!);
        delete original.subscription;
        await t.redis.hdel(key, id!);
        await t.redis.hset(key, order!, JSON.stringify(original));
      }
      const fake = t.app.get<FakePayments>(PAYMENTS);
      const change = (planKey: string) =>
        ok(s.client.post(s.base + '/billing/change-plan', { planKey }), 202);
      await change('studio_pro');
      await change('studio_brand');
      // A renewal makes last_transaction_id unrelated to the two prorations.
      await emit(s.client, { type: 'subscription.paid', requestId });
      // The refund now reads Redis directly. Seed the two insertion orders in the hash itself.
      const records = Object.entries(await t.redis.hgetall(key))
        .filter(([, value]) => JSON.parse(value).order === order)
        .sort(([, a], [, b]) => JSON.parse(a).amount_paid - JSON.parse(b).amount_paid);
      await t.redis.hdel(key, ...records.map(([id]) => id));
      for (const [id, value] of legacy ? records.reverse() : records)
        await t.redis.hset(key, id, value);
      const amounts = async () =>
        (await fake.transactions())
          .filter((c) => c.order === order)
          .sort((a, b) => Number(a.amount_paid) - Number(b.amount_paid))
          .map((c) => c.refunded_amount);
      for (const next of ['studio_pro', 'studio_start']) {
        await change(next);
        expect(await amounts()).toEqual(next === 'studio_pro' ? [0, 0, 4000] : [0, 3000, 4000]);
      }
    },
  );

  it.each([true, false])(
    'refunds Start after Pro, with the upgrade refunded = %s',
    async (downgrade) => {
      const s = await studio(t, null);
      const requestId = await subscribe(s);
      const purchase = await paymentOf(requestId);
      const fake = t.app.get<FakePayments>(PAYMENTS);
      const change = (planKey: string) =>
        ok(s.client.post(s.base + '/billing/change-plan', { planKey }), 202);
      await change('studio_pro');
      if (downgrade) await change('studio_start');
      const charges = (await fake.transactions()).filter(
        (c) => c.order === purchase.providerPaymentId,
      );
      expect(charges).toHaveLength(2);
      expect(charges.find((c) => c.id === purchase.providerTransactionId)).toMatchObject({
        status: 'paid',
        amount_paid: 2500,
      });
      expect(charges.find((c) => c.id !== purchase.providerTransactionId)).toMatchObject({
        status: downgrade ? 'refunded' : 'paid',
        amount_paid: 3000,
        refunded_amount: downgrade ? 3000 : 0,
      });
      await reconcile();
      expect(await paymentOf(requestId)).toMatchObject({
        status: 'paid',
        refundedAmountMinor: null,
      });
      afterAnHour();
      await emit(s.client, { type: 'refund.created', requestId });
      expect((await subscriptionOf(s)).active).toBe(!downgrade);
      await reconcile();
      expect((await subscriptionOf(s)).active).toBe(!downgrade);
      expect((await paymentOf(requestId)).status).toBe('refunded');
    },
  );

  it('keeps the plan when a paid renewal outlives the refunded purchase', async () => {
    const s = await studio(t, null);
    const requestId = await subscribe(s);
    await emit(s.client, { type: 'subscription.paid', requestId });
    afterAnHour();
    await emit(s.client, { type: 'refund.created', requestId });
    expect((await paymentOf(requestId)).status).toBe('refunded');
    expect((await subscriptionOf(s)).active).toBe(true);
    await reconcile();
    expect((await subscriptionOf(s)).active).toBe(true);
  });

  it('reads the old order key without losing it to a new proration', async () => {
    const s = await studio(t, null);
    const requestId = await subscribe(s);
    const purchase = await paymentOf(requestId);
    const id = purchase.providerTransactionId!;
    const order = purchase.providerPaymentId!;
    const stored = JSON.parse((await t.redis.hget('fake-transactions', id))!);
    delete stored.subscription;
    await t.redis.hdel('fake-transactions', id);
    await t.redis.hset('fake-transactions', order, JSON.stringify(stored));
    await ok(s.client.post(s.base + '/billing/change-plan', { planKey: 'studio_pro' }), 202);
    await ok(s.client.post(s.base + '/billing/change-plan', { planKey: 'studio_start' }), 202);
    const charges = await t.app.get<FakePayments>(PAYMENTS).transactions();
    expect(charges.find((c) => c.id === id)).toMatchObject({
      order,
      status: 'paid',
      subscription: `sub_fake_${requestId}`,
    });
    afterAnHour();
    await emit(s.client, { type: 'refund.created', requestId });
    expect((await subscriptionOf(s)).active).toBe(false);
    expect(await t.redis.hexists('fake-transactions', order)).toBe(0);
  });
});

it('replays each fake event verbatim after concurrent delivery and intervening changes', async () => {
  const s = await studio(t, null);
  const dto = await ok(
    s.client.post<CheckoutDto>(s.base + '/billing/checkout', { planKey: 'studio_start' }),
    201,
  );
  const { requestId } = dto;
  const fake = t.app.get<FakePayments>(PAYMENTS);
  const sub = 'sub_fake_' + requestId;
  const state = async () => ({
    checkout: await fake.getCheckout(checkoutId(dto)),
    subscription: await fake.getSubscription(sub),
    charges: (await fake.transactionPage({ customer_id: 'cus_fake_' + requestId }, 1)).items,
  });
  const events = [
    { type: 'checkout.completed' },
    { type: 'subscription.update', planKey: 'studio_pro' },
    { type: 'subscription.update', planKey: 'studio_brand' },
    { type: 'subscription.update', planKey: 'studio_start' },
    { type: 'subscription.paid' },
    { type: 'subscription.scheduled_cancel' },
    { type: 'subscription.canceled' },
    { type: 'refund.created', refundAmountMinor: 500 },
    { type: 'dispute.created' },
  ] as const;
  const deliveries = [];
  for (const [index, event] of events.entries()) {
    const input = { ...event, requestId, eventId: 'evt_replay_' + index };
    const [a, b] = await Promise.all([fake.emit(input), fake.emit(input)]);
    expect(b).toEqual(a);
    deliveries.push({ input, original: a });
  }
  const snapshot = await state();
  expect(snapshot.checkout).toMatchObject({ order: { amount_paid: 2500 } });
  expect(snapshot.subscription.status).toBe('canceled');
  expect(snapshot.charges).toHaveLength(4);
  expect(snapshot.charges).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ amount_paid: 3000, status: 'refunded' }),
      expect.objectContaining({ amount_paid: 4000, status: 'refunded' }),
      expect.objectContaining({ amount_paid: 2500, status: 'paid' }),
      expect.objectContaining({ amount_paid: 2500, status: 'chargedBack', refunded_amount: 500 }),
    ]),
  );
  for (const { input, original } of deliveries) {
    expect(await fake.emit({ ...input, occurredAt: new Date(Date.now() + DAY) })).toEqual(original);
    expect(await state()).toEqual(snapshot);
  }
});

it('cannot replay the signed event of another purchase by reusing its event id', async () => {
  const a = await start(await buyer());
  const b = await start(await buyer());
  const fake = t.app.get<FakePayments>(PAYMENTS);
  const event = { type: 'checkout.completed', eventId: 'evt_shared' };
  await fake.emit({ ...event, requestId: a.requestId });
  await expect(fake.emit({ ...event, requestId: b.requestId })).rejects.toMatchObject({
    code: 'conflict',
  });
  expect(await fake.getCheckout(checkoutId(b))).toMatchObject({ status: 'pending' });
});

it('stores a scheduled cancellation even when the provider clock was ahead', async () => {
  const s = await studio(t, null);
  const requestId = await subscribe(s);
  const fake = t.app.get<FakePayments>(PAYMENTS);
  const occurredAt = new Date(Date.now() + HOUR);
  await fake.emit({ requestId, type: 'subscription.active', occurredAt });
  await ok(s.client.post(`${s.base}/billing/cancel`), 202);
  expect((await fake.getSubscription('sub_fake_' + requestId)).status).toBe('scheduled_cancel');
  await reconcile();
  expect((await subscriptionOf(s)).status).toBe('scheduled_cancel');
  await expect(fake.cancelSubscription('missing')).rejects.toMatchObject({ code: 'not_found' });
});

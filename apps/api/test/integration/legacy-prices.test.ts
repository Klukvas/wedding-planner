/**
 * Prices dropped from the seed (UAH and PLN) stay in the database for past payments: they are
 * never offered again, but a payment made with one completes, shows and refunds as before.
 */
import type {
  CheckoutDto,
  PricingDto,
  StudioBillingDto,
  WeddingBillingDto,
} from '@wp/core/contracts/billing';
import { seedPlans } from '@wp/db/seed';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeProductId, type FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
import { couple, ok } from './fixtures.js';
import { errorCode, startTestApp, type Reply, type TestApp } from './harness.js';
import { studio } from './studio-fixtures.js';

const UAH_PRICE = 99900;

/** Puts a UAH row in place as an older release left it, and puts back whatever was there. */
async function legacyRow(
  t: TestApp,
  planKey: string,
  interval: 'once' | 'month',
  providerProductId: string | null,
) {
  const where = { planKey_currency_interval: { planKey, currency: 'UAH' as const, interval } };
  const before = await t.db.planPrice.findUnique({ where });
  const row = await t.db.planPrice.upsert({
    where,
    create: { planKey, currency: 'UAH', interval, amountMinor: UAH_PRICE, providerProductId },
    update: { amountMinor: UAH_PRICE, providerProductId },
  });
  onTestFinished(async () => {
    if (!before) {
      await t.db.planPrice.delete({ where: { id: row.id } });
      return;
    }
    const { amountMinor, providerProductId: product, updatedAt } = before;
    await t.db.planPrice.update({
      where: { id: row.id },
      data: { amountMinor, providerProductId: product, updatedAt },
    });
  });
  return row;
}

const drivers = {
  fake: {},
  creem: {
    PAYMENTS_DRIVER: 'creem',
    CREEM_API_KEY: 'creem_test_example',
    CREEM_WEBHOOK_SECRET: 'whsec_example',
    // Nothing here may reach the real provider.
    CREEM_API_BASE: 'http://127.0.0.1:9/v1',
  },
};

describe.each(Object.entries(drivers))('a legacy UAH price under %s', (driver, env) => {
  it('is never offered, even with a product id', async () => {
    const t = await startTestApp({ env });
    onTestFinished(() => t.close());
    await legacyRow(t, 'couple_full', 'once', `prod_legacy_full_${driver}`);
    await legacyRow(t, 'studio_start', 'month', `prod_legacy_start_${driver}`);

    const prices = await ok(t.client().get<PricingDto>('/billing/prices?weddingCurrency=UAH'));
    expect(prices.currencies).not.toContain('UAH');
    expect(prices.plans.flatMap((p) => p.prices).some((p) => p.currency === 'UAH')).toBe(false);

    const f = await couple(t, `legacy-${driver}@example.test`);
    const billing = await ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`));
    expect(billing.prices.map((p) => p.currency)).not.toContain('UAH');
    const refused = await f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {
      currency: 'UAH',
    });
    expect(errorCode(refused)).toBe('not_configured');

    const s = await studio(t, null);
    const studioBilling = await ok(s.client.get<StudioBillingDto>(`${s.base}/billing`));
    expect(studioBilling.plans.flatMap((p) => p.prices).some((p) => p.currency === 'UAH')).toBe(
      false,
    );
    // A studio asking for UAH falls through to a sold currency, never to the legacy row.
    await s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, {
      planKey: 'studio_start',
      currency: 'UAH',
    });
    const opened = await t.db.payment.findMany({ where: { studioId: s.studioId } });
    expect(opened.map((p) => p.currency)).toEqual(driver === 'fake' ? ['USD'] : []);
  });
});

describe('a UAH checkout opened before only dollars were sold', () => {
  it('completes, shows in hryvnias and is refunded', async () => {
    const t = await startTestApp();
    onTestFinished(() => t.close());
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const deliver = async (type: string, object: object) => {
      const { rawBody, headers } = fake.sign(type, object);
      await ok(
        t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
          ...headers,
          'content-type': 'application/json',
        }) as Promise<Reply>,
      );
    };
    await legacyRow(t, 'couple_full', 'once', null);

    const f = await couple(t, 'legacy-buyer@example.test');
    const { requestId } = await ok(
      f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}),
      201,
    );
    // The page as an older release opened it, in hryvnias.
    const product = fakeProductId('couple_full', 'UAH', 'once');
    const opened = await t.db.payment.update({
      where: { requestId },
      data: { currency: 'UAH', amountMinor: UAH_PRICE, providerProductId: product },
    });
    const order = `ord_${requestId}`;
    await deliver('checkout.completed', {
      id: opened.providerCheckoutId,
      request_id: requestId,
      status: 'completed',
      product: { id: product },
      order: { id: order, amount: UAH_PRICE, amount_paid: UAH_PRICE, currency: 'UAH' },
      metadata: { requestId },
    });
    const billingOf = () => ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`));
    const bought = await billingOf();
    expect(bought.plan.key).toBe('couple_full');
    expect(bought.payments).toMatchObject([
      {
        requestId,
        status: 'paid',
        currency: 'UAH',
        amountMinor: UAH_PRICE,
        paid: { amountMinor: UAH_PRICE, currency: 'UAH' },
        refundDue: null,
      },
    ]);

    const transaction = {
      id: `tran_${requestId}`,
      order,
      status: 'refunded',
      currency: 'UAH',
      amount: UAH_PRICE,
      amount_paid: UAH_PRICE,
      refunded_amount: UAH_PRICE,
    };
    const list = vi.spyOn(fake, 'transactions').mockResolvedValue([transaction]);
    onTestFinished(() => list.mockRestore());
    const read = vi.spyOn(fake, 'getCheckout').mockResolvedValue({
      id: opened.providerCheckoutId,
      status: 'completed',
      order: { id: order, transaction: transaction.id },
    });
    onTestFinished(() => read.mockRestore());
    await deliver('refund.created', {
      id: `ref_${requestId}`,
      refund_amount: UAH_PRICE,
      refund_currency: 'UAH',
      order,
      metadata: { requestId },
      transaction,
    });
    const refunded = await billingOf();
    expect(refunded.plan.key).toBe('couple_free');
    expect(refunded.payments).toMatchObject([
      { requestId, status: 'refunded', refunded: { amountMinor: UAH_PRICE, currency: 'UAH' } },
    ]);
  });
});

describe('product ids from the settings', () => {
  const FULL = { planKey: 'couple_full', currency: 'USD' as const, interval: 'once' as const };
  const START = { planKey: 'studio_start', currency: 'USD' as const, interval: 'month' as const };
  const idOf = async (t: TestApp, key: typeof FULL | typeof START) =>
    (await t.db.planPrice.findUniqueOrThrow({ where: { planKey_currency_interval: key } }))
      .providerProductId;

  /** Gives the seeded rows old ids and puts every row back as it was afterwards. */
  async function oldIds(t: TestApp) {
    const before = await t.db.planPrice.findMany();
    onTestFinished(async () => {
      for (const { id, providerProductId, updatedAt } of before) {
        await t.db.planPrice.update({ where: { id }, data: { providerProductId, updatedAt } });
      }
    });
    for (const key of [FULL, START]) {
      await t.db.planPrice.update({
        where: { planKey_currency_interval: key },
        data: { providerProductId: `prod_old_${key.planKey}` },
      });
    }
    return legacyRow(t, 'couple_full', 'once', 'prod_old_legacy');
  }

  it('under creem are set or cleared for every seeded price', async () => {
    const t = await startTestApp();
    onTestFinished(() => t.close());
    const legacy = await oldIds(t);
    await seedPlans(t.db, {
      PAYMENTS_DRIVER: 'creem',
      CREEM_PRODUCT_COUPLE_FULL_USD_ONCE: ' prod_example_full ',
      CREEM_PRODUCT_STUDIO_START_USD_MONTH: '',
    });
    expect(await idOf(t, FULL)).toBe('prod_example_full');
    expect(await idOf(t, START)).toBeNull();
    const kept = await t.db.planPrice.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(kept.providerProductId).toBe('prod_old_legacy');
  });

  it('under fake are only written when set', async () => {
    const t = await startTestApp();
    onTestFinished(() => t.close());
    await oldIds(t);
    await seedPlans(t.db, { CREEM_PRODUCT_COUPLE_FULL_USD_ONCE: 'prod_example_full' });
    expect(await idOf(t, FULL)).toBe('prod_example_full');
    expect(await idOf(t, START)).toBe('prod_old_studio_start');
  });

  it('are not sold under fake after going back from creem', async () => {
    const t = await startTestApp();
    onTestFinished(() => t.close());
    await oldIds(t);
    const productOf = async (requestId: string) =>
      (await t.db.payment.findUniqueOrThrow({ where: { requestId } })).providerProductId;

    const f = await couple(t, 'back-to-fake@example.test');
    const { requestId } = await ok(
      f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}),
      201,
    );
    expect(await productOf(requestId)).toBe(fakeProductId('couple_full', 'USD', 'once'));
    await ok(f.client.post('/billing/fake/events', { type: 'checkout.completed', requestId }));
    const billing = await ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`));
    expect(billing.plan.key).toBe('couple_full');
    expect(billing.payments).toMatchObject([{ requestId, status: 'paid' }]);

    const s = await studio(t, null);
    const opened = await ok(
      s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, { planKey: 'studio_start' }),
      201,
    );
    expect(await productOf(opened.requestId)).toBe(fakeProductId('studio_start', 'USD', 'month'));
  });
});

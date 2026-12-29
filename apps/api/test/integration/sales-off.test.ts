import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { PLAN_KEYS } from '@wp/config/plans';
import type { PricingDto, WeddingBillingDto } from '@wp/core/contracts/billing';
import { hashToken } from '@wp/core/tokens';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createLogger } from '../../src/common/logger.js';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { BillingAlerts } from '../../src/modules/billing/alerts.js';
import { PaymentEffects } from '../../src/modules/billing/effects.js';
import { checkoutObject, subscriptionObject } from '../../src/modules/billing/objects.js';
import { PaymentWebhooks } from '../../src/modules/billing/payment-webhooks.js';
import { Reconciliation } from '../../src/modules/billing/reconcile.js';
import { DisabledPayments } from '../../src/providers/payments/disabled.js';
import { PAYMENTS, type PaymentProvider } from '../../src/providers/payments/payments.js';
import { signBody } from '../../src/providers/payments/signature.js';
import { WorkerModule } from '../../src/worker.module.js';
import { couple, ok, type Fixture } from './fixtures.js';
import { startTestApp, type TestApp } from './harness.js';

const disabled = { code: 'feature_unavailable', details: { reason: 'sales_disabled' } };
const hidden = { status: 404, body: { error: { code: 'not_found' } } };
const product = 'prod_previous';
const price = { planKey: 'couple_full', interval: 'once', currency: 'USD' } as const;

afterEach(() => vi.restoreAllMocks());

async function setProduct(t: TestApp, providerProductId: string | null) {
  const { id, ...original } = await t.db.planPrice.findFirstOrThrow({
    where: price,
    select: { id: true, providerProductId: true, updatedAt: true },
  });
  onTestFinished(async () => {
    await t.db.planPrice.update({ where: { id }, data: original });
  });
  return t.db.planPrice.update({ where: { id }, data: { providerProductId } });
}

it('starts the production API and worker without payment keys and keeps daily cleanup', async () => {
  const register = vi.spyOn(PaymentWebhooks.prototype, 'register');
  const t = await startTestApp({
    env: {
      NODE_ENV: 'production',
      DEPLOY_TARGET: 'production',
      SUPPORT_EMAIL: 'help@wedding.example',
      MAIL_FROM: 'mail@wedding.example',
      STORAGE_DRIVER: 'fs',
      ALLOW_LOCAL_STORAGE: 'true',
      FEATURE_AI_ASSISTANT: 'off',
      APP_SECRET: 'a'.repeat(32),
      INVITE_TOKEN_SECRET: 'b'.repeat(32),
      INTERNAL_API_SECRET: 'c'.repeat(32),
      WEB_ORIGIN: 'https://wedding.example',
      MAIL_DRIVER: 'brevo',
      BREVO_API_KEY: 'test',
      PAYMENTS_DRIVER: 'off',
      FEATURE_ANNUAL_BILLING: 'on',
    },
  });
  onTestFinished(() => t.close());
  await setProduct(t, product);
  expect(t.app.get(PAYMENTS)).toBeInstanceOf(DisabledPayments);
  const prices = await ok(t.client().get<PricingDto>('/billing/prices'));
  expect(prices).toMatchObject({ salesEnabled: false, annualBilling: false, currencies: [] });
  expect(prices.plans.map((p) => p.key)).toEqual(PLAN_KEYS);
  expect(prices.plans.flatMap((p) => p.prices)).toEqual([]);

  const worker = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(t.config, createLogger('silent')),
    { logger: false, abortOnError: false },
  );
  onTestFinished(() => worker.close());
  expect(register).not.toHaveBeenCalled();
  const provider = worker.get<PaymentProvider>(PAYMENTS);
  const reads = [
    vi.spyOn(provider, 'getCheckout'),
    vi.spyOn(provider, 'listSubscriptions'),
    vi.spyOn(provider, 'transactionPage'),
  ];
  const now = new Date();
  const receivedAt = new Date(now.getTime() - 91 * 86_400_000);
  const { id } = await t.db.webhookEvent.create({
    data: {
      provider: 'creem',
      eventId: 'old',
      eventType: 'checkout.completed',
      occurredAt: receivedAt,
      receivedAt,
      payload: { id: 'old' },
    },
  });
  const result = await worker.get(CronRegistry).runAll(now);
  expect(result.failed).toEqual([]);
  expect(result.ran).toEqual(
    expect.arrayContaining(['billing-reconcile', 'studio-cover', 'rsvp-reminders']),
  );
  expect(await t.db.webhookEvent.findUnique({ where: { id } })).toMatchObject({ payload: {} });
  await worker.get(Reconciliation).run(now);
  for (const read of reads) expect(read).not.toHaveBeenCalled();
});

it.each(['creem', 'fake'])(
  'keeps %s sales enabled with partial product settings',
  async (driver) => {
    const t = await startTestApp({
      env: {
        PAYMENTS_DRIVER: driver,
        CREEM_API_KEY: 'test',
        CREEM_WEBHOOK_SECRET: 'test',
        // Nothing here may reach the real provider.
        CREEM_API_BASE: 'http://127.0.0.1:9/v1',
      },
    });
    onTestFinished(() => t.close());
    const usd = await setProduct(t, product);
    const prices = await ok(t.client().get<PricingDto>('/billing/prices'));
    expect(prices.salesEnabled).toBe(true);
    const full = prices.plans.find((p) => p.key === 'couple_full')!;
    expect(full.prices).toEqual([
      { currency: 'USD', interval: 'once', amountMinor: usd.amountMinor },
    ]);
    const f = await couple(t, 'enabled@example.test');
    expect(await ok(f.client.get(`${f.base}/billing`))).toMatchObject({
      salesEnabled: true,
      purchasable: true,
    });
  },
);

describe('sales off with previous provider settings and purchases', () => {
  let t: TestApp;
  const secrets = { fake: 'fake-test', creem: 'creem-test' };
  beforeAll(async () => {
    t = await startTestApp({
      env: {
        PAYMENTS_DRIVER: 'off',
        FAKE_PAYMENTS_SECRET: secrets.fake,
        CREEM_WEBHOOK_SECRET: secrets.creem,
        FEATURE_ANNUAL_BILLING: 'on',
      },
    });
  });
  afterAll(() => t.close());

  const purchase = (f: Fixture, status: 'pending' | 'held' | 'paid') =>
    t.db.payment.create({
      data: {
        ...price,
        status,
        weddingId: f.weddingId,
        userId: f.userId,
        amountMinor: 3900,
        provider: 'creem',
        requestId: randomUUID(),
        providerProductId: product,
        providerCheckoutId: randomUUID(),
      },
    });

  it('refuses reuse and replacement before the checkout counter or a saved URL is read', async () => {
    await setProduct(t, product);
    const f = await couple(t, 'pending@example.test');
    const pending = await purchase(f, 'pending');
    const key = `billing:url:${pending.requestId}`;
    const url = 'https://example.test/checkout';
    await t.redis.set(key, url);
    const read = vi.spyOn(t.redis, 'get');
    for (const body of [
      { currency: 'USD' },
      { currency: 'USD', replace: true },
      { currency: 'UAH' },
    ]) {
      expect(await f.client.post(`${f.base}/billing/checkout`, body)).toMatchObject({
        status: 403,
        body: { error: disabled },
      });
    }
    expect(read).not.toHaveBeenCalledWith(key);
    expect(await t.redis.get(key)).toBe(url);
    expect(await t.redis.exists(`rl:${hashToken('billing:' + f.userId).slice(0, 32)}:a`)).toBe(0);
    expect(await t.db.payment.findMany({ where: { weddingId: f.weddingId } })).toEqual([pending]);
    expect(await ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`))).toMatchObject({
      salesEnabled: false,
      plan: { key: 'couple_free' },
      purchasable: false,
      unavailableReason: 'sales_disabled',
      prices: [],
    });
  });

  it('preserves Full and its receipt for an already paid wedding', async () => {
    const f = await couple(t, 'paid@example.test');
    const paid = await purchase(f, 'paid');
    expect(await ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`))).toMatchObject({
      salesEnabled: false,
      plan: { key: 'couple_full', source: 'purchase' },
      purchasable: false,
      prices: [],
      payments: [{ requestId: paid.requestId, status: 'paid' }],
    });
  });

  it('hides both webhooks and all fake routes without processing or recording events', async () => {
    const f = await couple(t, 'events@example.test');
    const pending = await purchase(f, 'pending');
    const requestId = pending.requestId;
    const type = 'checkout.completed';
    const raw = JSON.stringify({
      id: randomUUID(),
      eventType: type,
      created_at: Date.now(),
      object: {
        id: pending.providerCheckoutId,
        request_id: requestId,
        status: 'completed',
        product,
        order: { id: 'order', amount: 3900, currency: 'USD' },
      },
    });
    const parse = vi.spyOn(t.app.get<PaymentProvider>(PAYMENTS), 'parseWebhook');
    const anonymous = t.client({ origin: null });
    for (const [driver, secret] of Object.entries(secrets)) {
      const path = `/billing/webhooks/${driver}`;
      expect(await anonymous.post(path, raw)).toMatchObject(hidden);
      expect(
        await anonymous.request('POST', path, raw, { 'creem-signature': signBody(raw, secret) }),
      ).toMatchObject(hidden);
    }
    const checkout = `/billing/fake/checkouts/ch_fake_${randomUUID()}`;
    for (const client of [anonymous, f.client]) {
      expect(await client.get(checkout)).toMatchObject(hidden);
      expect(await client.post(`${checkout}/complete`)).toMatchObject(hidden);
      expect(await client.post('/billing/fake/events', { requestId, type })).toMatchObject(hidden);
    }
    await expect(t.app.get(PaymentWebhooks).process(Buffer.from(raw), {})).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(parse).not.toHaveBeenCalled();
    expect(await t.db.webhookEvent.count()).toBe(0);
    expect(await t.db.studioSubscription.count()).toBe(0);
    expect(await t.db.payment.findMany({ where: { weddingId: f.weddingId } })).toEqual([pending]);
    expect(await ok(f.client.get(`${f.base}/billing`))).toMatchObject({
      plan: { key: 'couple_free' },
    });
  });

  it('blocks manual acceptance and every direct effect before they can change a held payment', async () => {
    const f = await couple(t, 'held@example.test');
    const held = await purchase(f, 'held');
    const reference = held.requestId;
    const transaction = vi.spyOn(t.app.get(BillingAlerts), 'transaction');
    await expect(t.app.get(Reconciliation).accept(reference)).rejects.toMatchObject(disabled);
    expect(transaction).not.toHaveBeenCalled();
    const effects = t.app.get(PaymentEffects);
    const alert = vi.fn();
    const defer = vi.fn();
    const now = new Date();
    const object = { id: held.providerCheckoutId, request_id: reference };
    const event = { type: 'checkout.completed', id: 'event', occurredAt: now, object };
    const sub = subscriptionObject.parse({ id: 'sub' });
    for (const call of [
      () => effects.apply(event, t.db, alert, defer),
      () =>
        effects.apply(
          { ...event, type: 'refund.created', object: { checkout: object } },
          t.db,
          alert,
          defer,
        ),
      () => effects.checkoutCompleted(checkoutObject.parse(object), now, t.db, alert, defer),
      () => effects.subscriptionChanged(sub, 'active', now, t.db, alert, defer),
      () => effects.checkCharge(held),
      () => effects.recoverCharge(held),
      () => effects.accept(reference, t.db),
    ]) {
      await expect(call()).rejects.toMatchObject(disabled);
    }
    expect(alert).not.toHaveBeenCalled();
    expect(defer).not.toHaveBeenCalled();
    expect(await t.db.payment.findUnique({ where: { id: held.id } })).toEqual(held);
    expect(await ok(f.client.get(`${f.base}/billing`))).toMatchObject({
      heldPayment: { requestId: reference },
      plan: { key: 'couple_free' },
    });
  });
});

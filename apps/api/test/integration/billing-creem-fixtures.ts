/** Recorded API answers. The signed events below are synthetic, no webhooks were captured. */
import type { CheckoutDto, StudioBillingDto } from '@wp/core/contracts/billing';
import { afterEach, beforeEach, vi } from 'vitest';
import { Plans } from '../../src/infra/plans.js';
import { REPORTER } from '../../src/infra/tokens.js';
import { PaymentWebhooks } from '../../src/modules/billing/payment-webhooks.js';
import { Reconciliation } from '../../src/modules/billing/reconcile.js';
import type { FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS, type PaymentProvider } from '../../src/providers/payments/payments.js';
import type { ErrorReporter } from '../../src/providers/sentry.js';
import brand from '../fixtures/creem/checkout-subscription-brand.json' with { type: 'json' };
import start from '../fixtures/creem/checkout-subscription-completed.json' with { type: 'json' };
import pro from '../fixtures/creem/subscription-changed-pro.json' with { type: 'json' };
import canceled from '../fixtures/creem/subscription-canceled.json' with { type: 'json' };
import refunded from '../fixtures/creem/transactions-search-refunded.json' with { type: 'json' };
import { ok } from './fixtures.js';
import { startTestApp, type TestApp } from './harness.js';
import { studio } from './studio-fixtures.js';

export let t: TestApp;
export let fake: FakePayments;
type Raw = Record<string, unknown>;
export const own = refunded.items.find((row) => row.id === canceled.last_transaction_id)!;
export let owned = <T>(value: T): T => value;
const restore: (() => Promise<void>)[] = [];
beforeEach(async () => {
  owned = (value) => value;
  t = await startTestApp();
  fake = t.app.get<FakePayments>(PAYMENTS);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T12:00:00Z') });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const undo of restore.splice(0)) await undo();
  await t.close();
});

export const run = () => t.app.get(Reconciliation).run(new Date());
export const send = async (type: string, object: object, at?: Date) => {
  const event = fake.sign(type, owned(object), undefined, at);
  await t.app.get(PaymentWebhooks).process(event.rawBody, event.headers);
};

export async function purchase(checkout: typeof start) {
  const s = await studio(t, null);
  const { request_id: requestId, metadata, subscription } = checkout;
  // The captured checkout and subscription belong to this test's studio.
  owned = (value) =>
    JSON.parse(
      JSON.stringify(value)
        .replaceAll(metadata.studioId, s.studioId)
        .replaceAll(metadata.userId, s.userId),
    );
  for (const [planKey, product] of [
    ['studio_start', start.product],
    ['studio_pro', pro.product],
    ['studio_brand', brand.product],
  ] as const) {
    const { id, providerProductId, updatedAt } = await t.db.planPrice.findFirstOrThrow({
      where: { planKey, currency: 'USD', interval: 'month' },
    });
    await t.db.planPrice.update({ where: { id }, data: { providerProductId: product.id } });
    restore.push(async () => {
      await t.db.planPrice.update({ where: { id }, data: { providerProductId, updatedAt } });
    });
  }
  await t.db.payment.create({
    data: {
      studioId: s.studioId,
      userId: s.userId,
      requestId,
      provider: 'fake',
      providerProductId: checkout.product.id,
      providerCheckoutId: checkout.id,
      amountMinor: checkout.order.amount_paid,
      planKey: metadata.planKey,
      currency: 'USD',
      interval: 'month',
    },
  });
  const provider = t.app.get<PaymentProvider>(PAYMENTS);
  const read = vi.spyOn(provider, 'getCheckout').mockResolvedValue(owned(checkout));
  let current: Raw = owned(subscription);
  const setSub = (sub: Raw) => {
    current = owned(sub);
  };
  const subs = vi.spyOn(provider, 'listSubscriptions').mockImplementation(async () => [current]);
  const get = vi.spyOn(provider, 'getSubscription').mockImplementation(async () => current);
  let rows: Raw[] = [];
  const setCharges = (list: Raw[]) => {
    rows = list;
  };
  const charges = vi.fn(async () => rows);
  const response = (items: Raw[], n: number) => ({
    items,
    pagination: {
      total_pages: 1,
      prev_page: null,
      total_records: items.length,
      current_page: n,
      next_page: null,
    },
  });
  const page = vi.fn(async (customer: string, n: number): Promise<unknown> =>
    response(
      rows.filter((row) => row.customer === customer),
      n,
    ),
  );
  vi.spyOn(provider, 'transactionPage').mockImplementation(async (filter, n) => {
    if ('customer_id' in filter) return page(filter.customer_id, n);
    if ('order_id' in filter)
      return response(
        rows.filter((row) => row.order === filter.order_id),
        n,
      );
    return response(
      (await charges()).filter(
        (row) =>
          row.status === filter.status ||
          (filter.status === 'chargeback' && row.status === 'chargedBack'),
      ),
      n,
    );
  });
  const confirm = async () => {
    const now = new Date().toISOString();
    setSub({
      ...(current.id === canceled.id ? canceled : current),
      status: 'canceled',
      updated_at: now,
      canceled_at: now,
      next_charge: null,
    });
    return current;
  };
  const cancel = vi.spyOn(provider, 'cancelImmediately').mockImplementation(confirm);
  const alerts = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
  const payment = () => t.db.payment.findUniqueOrThrow({ where: { requestId } });
  const row = () =>
    t.db.studioSubscription.findFirstOrThrow({ where: { purchaseRequestId: requestId } });
  const plan = async () => (await t.app.get(Plans).forStudio(s.studioId))?.key ?? null;
  const again = () =>
    s.client.post<CheckoutDto>(s.base + '/billing/checkout', { planKey: 'studio_start' });
  const billing = () => ok(s.client.get<StudioBillingDto>(s.base + '/billing'));
  return {
    read,
    subs,
    setSub,
    get,
    charges,
    setCharges,
    page,
    cancel,
    confirm,
    alerts,
    payment,
    row,
    plan,
    again,
    billing,
  };
}

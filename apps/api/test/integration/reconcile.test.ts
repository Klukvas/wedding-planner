/** The daily reconciliation: stages that fail alone, and refunds whose webhooks were lost. */
import type { CheckoutDto, FakeEventInput, WeddingBillingDto } from '@wp/core/contracts/billing';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Logger } from '../../src/common/logger.js';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { LOGGER, REPORTER } from '../../src/infra/tokens.js';
import { Reconciliation } from '../../src/modules/billing/reconcile.js';
import { fakeProductId, type FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS, type PaymentProvider } from '../../src/providers/payments/payments.js';
import type { ErrorReporter } from '../../src/providers/sentry.js';
import { couple, ok, type Fixture } from './fixtures.js';
import { startTestApp, type Client, type Reply, type TestApp } from './harness.js';
import { studio } from './studio-fixtures.js';

let t: TestApp;
let fake: FakePayments;
beforeAll(async () => {
  t = await startTestApp();
  fake = t.app.get<FakePayments>(PAYMENTS);
});
afterAll(() => t.close());
afterEach(() => void vi.restoreAllMocks());

let serial = 0;
const buyer = () => {
  serial += 1;
  return couple(t, `reconcile${serial}@example.test`);
};

const reconcile = () => t.app.get(Reconciliation).run(new Date());
const checkoutId = (dto: CheckoutDto) => dto.url.slice(dto.url.lastIndexOf('/') + 1);
const complete = (client: Client, dto: CheckoutDto) =>
  ok(client.post<{ status: string }>(`/billing/fake/checkouts/${checkoutId(dto)}/complete`));
const emit = (client: Client, input: Partial<FakeEventInput> & { requestId: string }) =>
  ok(client.post<{ status: string }>('/billing/fake/events', input));
const paymentOf = (requestId: string) => t.db.payment.findUniqueOrThrow({ where: { requestId } });
const planOf = async (f: Fixture) =>
  (await ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`))).plan.key;
const recorded = (paymentId: string, action: string) =>
  t.db.activityLog.count({ where: { entityId: paymentId, action } });

async function bought() {
  const f = await buyer();
  const dto = await ok(f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}), 201);
  await complete(f.client, dto);
  expect(await planOf(f)).toBe('couple_full');
  return { f, requestId: dto.requestId };
}

/** The provider's transaction list with some more made up for the test. */
function moreTransactions(...extra: Record<string, unknown>[]) {
  const list = fake.transactions.bind(fake);
  vi.spyOn(fake, 'transactions').mockImplementation(async () => [
    ...(await list()).filter((row) => !extra.some((change) => change.id === row.id)),
    ...extra,
  ]);
}

describe('a failing stage', () => {
  it('lets the others run, fails the scan once and releases its lease', async () => {
    const { f, requestId } = await bought();
    await emit(f.client, { type: 'refund.created', requestId, deliver: false });
    const listed = vi
      .spyOn(fake, 'listSubscriptions')
      .mockRejectedValue(new Error('provider unavailable'));
    const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
    const logged = vi.spyOn(t.app.get<Logger>(LOGGER), 'error');
    const now = new Date();

    const result = await t.app.get(CronRegistry).runAll(now);

    expect(result.failed).toEqual(['billing-reconcile']);
    // The refund stage still ran.
    expect(await paymentOf(requestId)).toMatchObject({ status: 'refunded' });
    expect(await planOf(f)).toBe('couple_free');
    const failures = capture.mock.calls.filter(([error]) =>
      String((error as Error).message).startsWith('Reconciliation stages failed'),
    );
    expect(failures).toHaveLength(1);
    expect((failures[0]![0] as Error).message).toBe('Reconciliation stages failed: subscriptions');
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'subscriptions' }),
      'Reconciliation stage failed',
    );
    const key = `billing-reconcile:${now.toISOString().slice(0, 10)}`;
    const lease = await t.db.notificationLog.findUniqueOrThrow({ where: { key } });
    expect(lease.status).toBe('pending');
    expect(lease.leaseUntil!.getTime()).toBeLessThanOrEqual(Date.now());

    // The next tick tries again and, with the provider back, finishes the day.
    listed.mockRestore();
    const again = await t.app.get(CronRegistry).runAll(now);
    expect(again.failed).toEqual([]);
    expect(await t.db.notificationLog.findUniqueOrThrow({ where: { key } })).toMatchObject({
      status: 'sent',
    });
  });

  it('names every stage that failed', async () => {
    vi.spyOn(fake, 'listSubscriptions').mockRejectedValue(new Error('down'));
    vi.spyOn(fake, 'transactions').mockRejectedValue(new Error('down'));
    await expect(reconcile()).rejects.toThrow(
      'Reconciliation stages failed: subscriptions, refunded, partialRefund, chargeback',
    );
  });
});

describe('a partial refund whose webhook was lost', () => {
  it('records the sum with the plan kept, once, and a later full refund takes the plan', async () => {
    const { f, requestId } = await bought();
    const { id, amountMinor } = await paymentOf(requestId);
    const part = Math.floor(amountMinor / 3);
    await emit(f.client, {
      type: 'refund.created',
      requestId,
      refundAmountMinor: part,
      deliver: false,
    });

    await reconcile();
    const first = await paymentOf(requestId);
    expect(first).toMatchObject({ status: 'paid', refundedAmountMinor: part });
    expect(await planOf(f)).toBe('couple_full');
    expect(await recorded(id, 'billing.partially_refunded')).toBe(1);

    // The same answer read again changes nothing.
    await reconcile();
    expect(await paymentOf(requestId)).toEqual(first);
    expect(await recorded(id, 'billing.partially_refunded')).toBe(1);

    await emit(f.client, {
      type: 'refund.created',
      requestId,
      refundAmountMinor: amountMinor - part,
      deliver: false,
    });
    await reconcile();
    expect(await paymentOf(requestId)).toMatchObject({
      status: 'refunded',
      refundedAmountMinor: amountMinor,
    });
    expect(await planOf(f)).toBe('couple_free');
    expect(await recorded(id, 'billing.refunded')).toBe(1);
  });
});

describe('a legacy UAH payment', () => {
  const UAH_PRICE = 99900;

  /** Puts a UAH row in place as an older release left it, and puts back whatever was there. */
  async function legacyRow() {
    const where = {
      planKey_currency_interval: {
        planKey: 'couple_full',
        currency: 'UAH' as const,
        interval: 'once' as const,
      },
    };
    const before = await t.db.planPrice.findUnique({ where });
    const row = await t.db.planPrice.upsert({
      where,
      create: {
        planKey: 'couple_full',
        currency: 'UAH',
        interval: 'once',
        amountMinor: UAH_PRICE,
        providerProductId: null,
      },
      update: { amountMinor: UAH_PRICE, providerProductId: null },
    });
    onTestFinished(async () => {
      if (!before) {
        await t.db.planPrice.delete({ where: { id: row.id } });
        return;
      }
      const { amountMinor, providerProductId, updatedAt } = before;
      await t.db.planPrice.update({
        where: { id: row.id },
        data: { amountMinor, providerProductId, updatedAt },
      });
    });
  }

  it('gets its partial and then its full refund in hryvnias', async () => {
    await legacyRow();
    const f = await buyer();
    const { requestId } = await ok(
      f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}),
      201,
    );
    const product = fakeProductId('couple_full', 'UAH', 'once');
    const opened = await t.db.payment.update({
      where: { requestId },
      data: { currency: 'UAH', amountMinor: UAH_PRICE, providerProductId: product },
    });
    const order = `ord_${requestId}`;
    const { rawBody, headers } = fake.sign('checkout.completed', {
      id: opened.providerCheckoutId,
      request_id: requestId,
      status: 'completed',
      product: { id: product },
      order: { id: order, amount: UAH_PRICE, amount_paid: UAH_PRICE, currency: 'UAH' },
      metadata: { requestId },
    });
    await ok(
      t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
        ...headers,
        'content-type': 'application/json',
      }) as Promise<Reply>,
    );
    expect(await planOf(f)).toBe('couple_full');

    const transaction = {
      id: `tran_${requestId}`,
      order,
      amount: UAH_PRICE,
      amount_paid: UAH_PRICE,
      currency: 'UAH',
      mode: 'test',
    };
    vi.spyOn(fake, 'getCheckout').mockResolvedValue({
      id: opened.providerCheckoutId,
      status: 'completed',
      order: { id: order, transaction: transaction.id },
    });
    moreTransactions({ ...transaction, status: 'partialRefund', refunded_amount: 33300 });
    await reconcile();
    expect(await paymentOf(requestId)).toMatchObject({
      status: 'paid',
      currency: 'UAH',
      refundedAmountMinor: 33300,
    });
    expect(await planOf(f)).toBe('couple_full');

    vi.restoreAllMocks();
    moreTransactions({ ...transaction, status: 'refunded', refunded_amount: UAH_PRICE });
    await reconcile();
    expect(await paymentOf(requestId)).toMatchObject({
      status: 'refunded',
      currency: 'UAH',
      refundedAmountMinor: UAH_PRICE,
    });
    expect(await planOf(f)).toBe('couple_free');
  });
});

describe('a renewal transaction', () => {
  it('leaves the purchase and the subscription alone', async () => {
    const s = await studio(t, null);
    const dto = await ok(
      s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, { planKey: 'studio_start' }),
      201,
    );
    await complete(s.client, dto);
    const purchase = await paymentOf(dto.requestId);
    expect(purchase).toMatchObject({
      status: 'paid',
      providerPaymentId: `ord_fake_${dto.requestId}`,
    });
    const renewal = {
      order: `ord_fake_${dto.requestId}_r1`,
      amount: purchase.amountMinor,
      amount_paid: purchase.amountMinor,
      currency: purchase.currency,
      mode: 'test',
    };
    moreTransactions(
      {
        ...renewal,
        id: 'tran_renewal_refunded',
        status: 'refunded',
        refunded_amount: purchase.amountMinor,
      },
      { ...renewal, id: 'tran_renewal_partial', status: 'partialRefund', refunded_amount: 100 },
      { ...renewal, id: 'tran_renewal_disputed', status: 'chargedBack', refunded_amount: 0 },
    );

    await reconcile();
    expect(await paymentOf(dto.requestId)).toEqual(purchase);
    const subscription = await t.db.studioSubscription.findFirstOrThrow({
      where: { purchaseRequestId: dto.requestId },
    });
    expect(subscription.status).toBe('active');
  });
});

it('finds the oldest refund on page eleven without an order lookup', async () => {
  const { requestId, f } = await bought();
  const payment = await paymentOf(requestId);
  const newest = Array.from({ length: 1000 }, (_, i) => ({ id: 'newer_' + i, status: 'refunded' }));
  const old = {
    id: payment.providerTransactionId!,
    order: payment.providerPaymentId,
    status: 'refunded',
    amount_paid: payment.amountMinor,
    refunded_amount: payment.amountMinor,
  };
  const read = vi
    .spyOn(t.app.get<PaymentProvider>(PAYMENTS), 'transactionPage')
    .mockImplementation(async (filter, n) => {
      const rows = 'status' in filter && filter.status === 'refunded' ? [...newest, old] : [];
      const total_pages = Math.ceil(rows.length / 100);
      return {
        items: rows.slice((n - 1) * 100, n * 100),
        pagination: {
          current_page: n,
          total_pages,
          total_records: rows.length,
          prev_page: n - 1 || null,
          next_page: n < total_pages ? n + 1 : null,
        },
      };
    });
  await reconcile();
  expect(read).toHaveBeenCalledWith({ status: 'refunded' }, 11);
  expect(read).toHaveBeenCalledTimes(13);
  expect(await planOf(f)).toBe('couple_free');
});

it('fails a malformed status pass but still finds a lost dispute and a partial refund', async () => {
  const a = await bought();
  const b = await bought();
  await emit(a.f.client, { type: 'dispute.created', requestId: a.requestId, deliver: false });
  await emit(b.f.client, {
    type: 'refund.created',
    requestId: b.requestId,
    refundAmountMinor: 500,
    deliver: false,
  });
  const page = fake.transactionPage.bind(fake);
  vi.spyOn(fake, 'transactionPage').mockImplementation(async (filter, n) => {
    const answer = await page(filter, n);
    if ('status' in filter && filter.status === 'refunded') answer.pagination.current_page = 2;
    return answer;
  });
  await expect(reconcile()).rejects.toThrow('Reconciliation stages failed: refunded');
  expect((await paymentOf(a.requestId)).status).toBe('disputed');
  expect(await paymentOf(b.requestId)).toMatchObject({ status: 'paid', refundedAmountMinor: 500 });
});

it('atomically records two simultaneous halves and ignores reversed or repeated delivery', async () => {
  const { f, requestId } = await bought();
  const { amountMinor, id, providerPaymentId } = await paymentOf(requestId);
  const half = { type: 'refund.created', requestId, refundAmountMinor: amountMinor / 2 };
  const events = await Promise.all(
    ['one', 'two'].map((eventId) => fake.emit({ ...half, eventId })),
  );
  const totals = events.map(
    ({ rawBody }) => JSON.parse(rawBody.toString()).object.transaction.refunded_amount,
  );
  expect(totals.sort()).toEqual([amountMinor / 2, amountMinor]);
  const page = await fake.transactionPage({ order_id: providerPaymentId! }, 1);
  expect(page.items).toMatchObject([{ status: 'refunded', refunded_amount: amountMinor }]);
  const reversed = events.sort(
    (a, b) =>
      JSON.parse(b.rawBody.toString()).object.transaction.refunded_amount -
      JSON.parse(a.rawBody.toString()).object.transaction.refunded_amount,
  );
  const deliver = async ({ rawBody, headers }: (typeof events)[number]) =>
    ok(
      t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
        ...headers,
        'content-type': 'application/json',
      }) as Promise<Reply>,
    );
  await Promise.all([deliver(reversed[0]!), deliver(reversed[1]!), reconcile()]);
  await deliver(reversed[1]!);
  expect(await planOf(f)).toBe('couple_free');
  expect(await recorded(id, 'billing.refunded')).toBe(1);
  expect(await recorded(id, 'billing.partially_refunded')).toBe(0);
});

it('reports unreadable subscriptions once without quoting provider data', async () => {
  const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
  vi.spyOn(fake, 'listSubscriptions').mockResolvedValue([
    { status: 'active' },
    { id: 'sub_invalid', status: '2000 EUR' },
  ]);
  await reconcile();
  await reconcile();
  expect(capture.mock.calls.map(([e]) => (e as Error).message)).toEqual([
    'Unreadable subscription in reconciliation',
    'Unknown status for subscription sub_invalid',
  ]);
});

it('rotates through unresolved checkouts with tied dates and finds an orderless reversal', async () => {
  const { requestId } = await bought();
  const old = await paymentOf(requestId);
  const now = new Date();
  await t.db.payment.update({
    where: { id: old.id },
    data: { providerTransactionId: null, createdAt: new Date(+now - 86_400_000) },
  });
  await t.db.payment.createMany({
    data: Array.from({ length: 400 }, (_, i) => ({
      provider: 'fake',
      requestId: 'stuck_' + i,
      providerCheckoutId: 'ch_stuck_' + i,
      providerPaymentId: 'ord_stuck_' + i,
      createdAt: now,
      status: 'paid' as const,
      planKey: 'couple_full',
      interval: 'once' as const,
      amountMinor: 3900,
      currency: 'USD' as const,
    })),
  });
  const checkout = fake.getCheckout.bind(fake);
  const tried = new Set<string>();
  const read = vi.spyOn(fake, 'getCheckout').mockImplementation(async (id) => {
    tried.add(id);
    return id.startsWith('ch_stuck_') ? { id, status: 'pending' } : checkout(id);
  });
  moreTransactions({
    id: old.providerTransactionId,
    order: null,
    status: 'refunded',
    amount_paid: old.amountMinor,
    refunded_amount: old.amountMinor,
  });
  for (let day = 0; day < 3; day++) {
    read.mockClear();
    await t.app.get(Reconciliation).run(new Date(+now + day * 86_400_000));
    expect(read.mock.calls.length).toBeLessThanOrEqual(200);
  }
  expect((await paymentOf(requestId)).status).toBe('refunded');
  expect(tried.size).toBe(401);
  read.mockClear();
  await t.app.get(Reconciliation).run(new Date(+now + 3 * 86_400_000));
  expect(read).toHaveBeenCalledTimes(200);
});

describe('refunds without running totals around the daily scan', () => {
  async function setup() {
    const { f, requestId } = await bought();
    const payment = await paymentOf(requestId);
    const paid = payment.paidAmountMinor!;
    const part = Math.floor(paid / 2);
    const currency = payment.paidCurrency!;
    const order = payment.providerPaymentId!;
    const id = payment.providerTransactionId!;
    const transaction = { id, order, amount_paid: paid, currency };
    const giveBack = (refundAmountMinor: number) =>
      fake.emit({ type: 'refund.created', requestId, refundAmountMinor });
    const signal = async (name: string, amount: number, shape: 'id' | 'paid' | 'bare') => {
      const { rawBody, headers } = fake.sign('refund.created', {
        id: name + '_' + requestId,
        refund_amount: amount,
        refund_currency: currency,
        ...(shape === 'bare'
          ? {}
          : { order, transaction: shape === 'id' ? id : transaction, metadata: { requestId } }),
      });
      await ok(
        t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
          ...headers,
          'content-type': 'application/json',
        }) as Promise<Reply>,
      );
    };
    const check = async (amount: number) => {
      expect(await paymentOf(requestId)).toMatchObject({
        status: amount === paid ? 'refunded' : 'paid',
        refundedAmountMinor: amount,
      });
      expect(await planOf(f)).toBe(amount === paid ? 'couple_free' : 'couple_full');
      expect(await recorded(payment.id, 'billing.partially_refunded')).toBe(1);
      expect(await recorded(payment.id, 'billing.refunded')).toBe(amount === paid ? 1 : 0);
    };
    return { paid, part, giveBack, signal, check };
  }

  it.each(['id', 'paid'] as const)(
    'keeps a scanned half through late and repeated %s copies',
    async (shape) => {
      const { giveBack, part, paid, signal, check } = await setup();
      await giveBack(part);
      await reconcile();
      await check(part);
      const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
      for (let i = 0; i < 3; i++) {
        await signal('ref_1', part, shape);
        await check(part);
      }
      // The second refund is not yet visible in the provider's search.
      await signal('ref_2', paid - part, shape);
      await check(part);
      expect(capture).not.toHaveBeenCalled();
      await giveBack(paid - part);
      await reconcile();
      await check(paid);
    },
  );

  it.each(['id', 'paid'] as const)(
    'settles two %s halves with a scan in between',
    async (shape) => {
      const { giveBack, part, paid, signal, check } = await setup();
      await giveBack(part);
      await signal('ref_1', part, shape);
      await reconcile();
      await check(part);
      await giveBack(paid - part);
      await signal('ref_2', paid - part, shape);
      await check(paid);
    },
  );

  it('settles a resent unmatched second half on the next scan', async () => {
    const { giveBack, part, paid, signal, check } = await setup();
    await giveBack(paid - part);
    await reconcile();
    await signal('ref_2', part, 'bare');
    const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
    await signal('ref_2', part, 'paid');
    await check(paid - part);
    expect(capture).not.toHaveBeenCalled();
    await giveBack(part);
    await reconcile();
    await check(paid);
  });
});

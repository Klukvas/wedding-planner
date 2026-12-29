/** The daily reconciliation: stages that fail alone, and refunds whose webhooks were lost. */
import type { CheckoutDto, FakeEventInput, WeddingBillingDto } from '@wp/core/contracts/billing';
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Logger } from '../../src/common/logger.js';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { LOGGER, REPORTER } from '../../src/infra/tokens.js';
import { Reconciliation } from '../../src/modules/billing/reconcile.js';
import { fakeProductId, type FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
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
  const list = fake.listTransactions.bind(fake);
  vi.spyOn(fake, 'listTransactions').mockImplementation(async (limit) => [
    ...(await list(limit)),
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
    vi.spyOn(fake, 'listTransactions').mockRejectedValue(new Error('down'));
    await expect(reconcile()).rejects.toThrow(
      'Reconciliation stages failed: subscriptions, reversals',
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

describe('a partial refund that reconciliation recorded before its webhook', () => {
  const deliver = async (type: string, object: object) => {
    const { rawBody, headers } = fake.sign(type, object);
    await ok(
      t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
        ...headers,
        'content-type': 'application/json',
      }) as Promise<Reply>,
    );
  };

  /** A purchase, its transaction as the provider lists it, and a refund webhook of it. */
  async function setUp() {
    const { f, requestId } = await bought();
    const payment = await paymentOf(requestId);
    const paid = payment.paidAmountMinor ?? payment.amountMinor;
    const currency = payment.paidCurrency ?? payment.currency;
    const order = `ord_fake_${requestId}`;
    const transaction = {
      id: `tran_${requestId}`,
      order,
      amount: paid,
      amount_paid: paid,
      currency,
      mode: 'test',
    };
    const listed = (refunded: number, status = 'partialRefund') => {
      vi.restoreAllMocks();
      moreTransactions({ ...transaction, status, refunded_amount: refunded });
    };
    // The two shapes of a webhook that states no running total.
    const shapes = {
      id: transaction.id,
      paid: { id: transaction.id, order, amount_paid: paid, currency },
    };
    const refund = (id: string, amount: number, shape: keyof typeof shapes) =>
      deliver('refund.created', {
        id: `${id}_${requestId}`,
        refund_amount: amount,
        refund_currency: currency,
        order,
        transaction: shapes[shape],
        metadata: { requestId },
      });
    return { f, requestId, paid, order, currency, listed, refund };
  }

  const doubtsOf = (capture: { mock: { calls: unknown[][] } }) =>
    capture.mock.calls
      .map(([error]) => String((error as Error).message))
      .filter((message) => message.startsWith('Refunds of payment'));

  it.each(['id', 'paid'] as const)(
    'is not counted twice when the late webhook has a transaction by %s',
    async (shape) => {
      const { f, requestId, paid, listed, refund } = await setUp();
      const part = Math.floor(paid / 2);
      listed(part);
      await reconcile();
      expect(await paymentOf(requestId)).toMatchObject({
        status: 'paid',
        refundedAmountMinor: part,
      });

      await refund('ref_1', part, shape);
      expect(await paymentOf(requestId)).toMatchObject({
        status: 'paid',
        refundedAmountMinor: part,
      });
      expect(await planOf(f)).toBe('couple_full');
    },
  );

  it.each(['id', 'paid'] as const)(
    'still takes the plan once two refunds with a transaction by %s add up to all of it',
    async (shape) => {
      const { f, requestId, paid, listed, refund } = await setUp();
      const part = Math.floor(paid / 2);
      await refund('ref_1', part, shape);
      listed(part);
      await reconcile();
      expect(await paymentOf(requestId)).toMatchObject({
        status: 'paid',
        refundedAmountMinor: part,
      });

      await refund('ref_2', paid - part, shape);
      expect(await paymentOf(requestId)).toMatchObject({
        status: 'refunded',
        refundedAmountMinor: paid,
      });
      expect(await planOf(f)).toBe('couple_free');
    },
  );

  it.each(['id', 'paid'] as const)(
    'keeps the plan and alerts once when a refund with a transaction by %s may complete the stored sum',
    async (shape) => {
      const { f, requestId, paid, order, listed, refund } = await setUp();
      const { id } = await paymentOf(requestId);
      const part = Math.floor(paid / 2);
      // Refund A reaches us only through reconciliation; its webhook was lost.
      listed(part);
      await reconcile();
      const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');

      // Refund B states no running total: nothing tells whether the stored sum is B itself.
      await refund('ref_2', paid - part, shape);
      expect(await paymentOf(requestId)).toMatchObject({
        status: 'paid',
        refundedAmountMinor: part,
      });
      expect(await planOf(f)).toBe('couple_full');
      expect(doubtsOf(capture)).toEqual([
        `Refunds of payment ${id} may add up to all of it; plan kept, check order ${order}`,
      ]);

      // The provider now lists the transaction as refunded: the next run takes the plan.
      listed(paid, 'refunded');
      await reconcile();
      expect(await paymentOf(requestId)).toMatchObject({
        status: 'refunded',
        refundedAmountMinor: paid,
      });
      expect(await planOf(f)).toBe('couple_free');
    },
  );

  it.each(['id', 'paid'] as const)(
    'never takes the plan when a stored half with a transaction by %s is sent again',
    async (shape) => {
      const { f, requestId, paid, listed, refund } = await setUp();
      const part = Math.floor(paid / 2);
      listed(part);
      await reconcile();
      const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');

      await refund('ref_1', part, shape);
      const doubts = doubtsOf(capture).length;
      // Resent copies give the same sum and raise no further doubt.
      await refund('ref_1', part, shape);
      await refund('ref_1', part, shape);
      expect(await paymentOf(requestId)).toMatchObject({
        status: 'paid',
        refundedAmountMinor: part,
      });
      expect(await planOf(f)).toBe('couple_full');
      expect(doubtsOf(capture)).toHaveLength(doubts);
    },
  );

  it('leaves a resent copy whose first copy changed nothing to the next run', async () => {
    const { f, requestId, paid, currency, listed, refund } = await setUp();
    const part = Math.floor(paid / 2);
    // Refund A, the larger half, reaches us only through reconciliation.
    listed(paid - part);
    await reconcile();
    // The first copy of refund B names no purchase; its resent copy does.
    await deliver('refund.created', {
      id: `ref_2_${requestId}`,
      refund_amount: part,
      refund_currency: currency,
    });
    const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
    await refund('ref_2', part, 'paid');
    // Known limit: no row says the first copy did nothing, and the stored sum could hold it.
    expect(await paymentOf(requestId)).toMatchObject({
      status: 'paid',
      refundedAmountMinor: paid - part,
    });
    expect(await planOf(f)).toBe('couple_full');
    expect(doubtsOf(capture)).toEqual([]);

    // The running total settles it.
    listed(paid, 'refunded');
    await reconcile();
    expect(await paymentOf(requestId)).toMatchObject({
      status: 'refunded',
      refundedAmountMinor: paid,
    });
    expect(await planOf(f)).toBe('couple_free');
  });
});

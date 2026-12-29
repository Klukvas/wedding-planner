/** How much of a payment has gone back, as shown in the provider's transaction record. */
import type { CheckoutDto, StudioBillingDto, WeddingBillingDto } from '@wp/core/contracts/billing';
import type { Payment } from '@wp/db';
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
import type { Tx } from '../../src/infra/transaction.js';
import { PaymentEffects } from '../../src/modules/billing/effects.js';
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

const raised = () => alerts.mock.calls.map(([error]) => (error as Error).message);

/** The seeded price of the Full plan in USD, and the same with tax added on top. */
const PRICE = 3900;
const CHARGED = 4797;
let serial = 0;

interface Bought {
  f: Fixture;
  requestId: string;
  order: string;
}

const deliver = async (type: string, object: object, eventId?: string) => {
  const { rawBody, headers } = fake.sign(type, object, eventId);
  await ok(
    t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
      ...headers,
      'content-type': 'application/json',
    }) as Promise<Reply>,
  );
};

async function bought(held = false, sparse = false) {
  serial += 1;
  const f = await couple(t, `refunds${serial}@example.test`);
  const { requestId } = await ok(f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}), 201);
  const payment = await t.db.payment.findUniqueOrThrow({ where: { requestId } });
  const order = `ord_${requestId}`;
  const id = 'tran_' + requestId;
  const checkout = {
    id: payment.providerCheckoutId,
    request_id: requestId,
    status: 'completed',
    product: { id: payment.providerProductId },
    order: {
      id: order,
      transaction: sparse ? undefined : id,
      amount: PRICE,
      amount_paid: CHARGED,
      tax_amount: 897,
      currency: 'USD',
      discount_amount: held ? 100 : undefined,
    },
    metadata: { requestId },
  };
  await deliver('checkout.completed', checkout);
  if (sparse) {
    const read = vi.spyOn(fake, 'getCheckout').mockResolvedValue({
      ...checkout,
      order: { ...checkout.order, transaction: id },
    });
    onTestFinished(() => read.mockRestore());
  }
  const list = vi.spyOn(fake, 'transactions');
  onTestFinished(() => list.mockRestore());
  const record = (refunded_amount: number, changes: object = {}) => {
    const status =
      refunded_amount >= CHARGED ? 'refunded' : refunded_amount ? 'partialRefund' : 'paid';
    const row = {
      id,
      order,
      status,
      currency: 'USD',
      amount_paid: CHARGED,
      refunded_amount,
      ...changes,
    };
    list.mockResolvedValue([row]);
    return row;
  };
  record(0);
  const signal = (eventId?: string) => deliver('refund.created', { transaction: id }, eventId);
  return { f, requestId, order, id, record, signal, list, checkout: payment.providerCheckoutId };
}

/** A refund or dispute of the purchase's order, with the given facts. */
const reversal = (
  { requestId, order }: Pick<Bought, 'requestId' | 'order'>,
  object: object,
  eventId?: string,
  type = 'refund.created',
) => deliver(type, { order, metadata: { requestId }, ...object }, eventId);

const seen = async ({ f }: Bought) => {
  const billing = await ok(f.client.get<WeddingBillingDto>(`${f.base}/billing`));
  const [payment] = billing.payments;
  return { status: payment!.status, refunded: payment!.refunded, plan: billing.plan.key };
};
const sum = (amountMinor: number) => ({ amountMinor, currency: 'USD' });
const recorded = async ({ requestId }: Pick<Bought, 'requestId'>, action: string) => {
  const { id } = await t.db.payment.findUniqueOrThrow({ where: { requestId } });
  return t.db.activityLog.count({ where: { entityId: id, action } });
};

describe('money returned for a renewal of a studio subscription', () => {
  const DAY = 86_400_000;

  /** A paid studio subscription, or a held one when its order charged only `charged`. */
  async function subscribed(charged?: number, sparse = false) {
    const s = await studio(t, null);
    const { requestId } = await ok(
      s.client.post<CheckoutDto>(`${s.base}/billing/checkout`, { planKey: 'studio_start' }),
      201,
    );
    const payment = await t.db.payment.findUniqueOrThrow({ where: { requestId } });
    const order = `ord_${requestId}`;
    await deliver('checkout.completed', {
      id: payment.providerCheckoutId,
      request_id: requestId,
      status: 'completed',
      product: { id: payment.providerProductId },
      order: {
        id: order,
        transaction: sparse ? undefined : `tran_${requestId}`,
        amount: charged ?? payment.amountMinor,
        amount_paid: sparse ? undefined : (charged ?? payment.amountMinor),
        currency: 'USD',
      },
      subscription: {
        id: `sub_${requestId}`,
        product: payment.providerProductId,
        status: 'active',
        current_period_end_date: new Date(Date.now() + 30 * DAY).toISOString(),
        metadata: { requestId, studioId: s.studioId },
      },
      metadata: { requestId },
    });
    const charge = {
      id: 'tran_' + requestId,
      order,
      status: 'paid',
      amount_paid: charged ?? payment.amountMinor,
      refunded_amount: null,
    };
    if (sparse) {
      const read = vi.spyOn(fake, 'getCheckout').mockResolvedValue({
        id: payment.providerCheckoutId,
        status: 'completed',
        order: { id: order, transaction: charge.id, amount_paid: charge.amount_paid },
      });
      onTestFinished(() => read.mockRestore());
    }
    const list = vi.spyOn(fake, 'transactions').mockResolvedValue([charge]);
    onTestFinished(() => list.mockRestore());
    // A renewal can carry the purchase's checkout and metadata with only its order to tell it apart.
    const renewal = (type: string, extra: object = {}) =>
      reversal(
        { requestId, order: `${order}_r1` },
        {
          id: `${type}_${requestId}`,
          checkout: { id: payment.providerCheckoutId, request_id: requestId },
          subscription: `sub_${requestId}`,
          ...extra,
        },
        undefined,
        type,
      );
    return { s, requestId, order, payment, amount: payment.amountMinor, renewal, charge, list };
  }

  const state = async (s: Studio, requestId: string) => {
    const payment = await t.db.payment.findUniqueOrThrow({ where: { requestId } });
    const billing = await ok(s.client.get<StudioBillingDto>(`${s.base}/billing`));
    return {
      status: payment.status,
      refunded: payment.refundedAmountMinor,
      active: billing.subscription?.active ?? false,
    };
  };

  it('leaves the purchase paid and the subscription running after a refund', async () => {
    const { s, requestId, amount, renewal } = await subscribed(undefined, true);
    await renewal('refund.created', {
      refund_amount: amount,
      refund_currency: 'USD',
      transaction: {
        id: `tran_r1_${requestId}`,
        order: `ord_${requestId}_r1`,
        status: 'refunded',
        amount_paid: amount,
        refunded_amount: amount,
        currency: 'USD',
      },
    });
    expect(await state(s, requestId)).toEqual({ status: 'paid', refunded: null, active: true });
    expect(raised().join()).toContain('A charge other than the purchase was refunded');
  });

  it.each(['refund', 'dispute'])('alerts on a renewal %s of a held purchase', async (kind) => {
    const { s, requestId, renewal } = await subscribed(100);
    await renewal(kind + '.created', { transaction: 'tran_r1_' + requestId });
    await renewal(kind + '.created');
    expect(await state(s, requestId)).toEqual({ status: 'held', refunded: null, active: false });
    expect(raised().filter((m) => m.includes('A charge other than the purchase'))).toHaveLength(2);
  });

  it.each(['order alone', 'transaction and order'])(
    'leaves the purchase paid and the subscription running after a dispute with %s',
    async (shape) => {
      const sparse = shape === 'order alone';
      const { s, requestId, renewal } = await subscribed(undefined, sparse);
      await renewal('dispute.created', sparse ? {} : { transaction: 'tran_r1_' + requestId });
      expect(await state(s, requestId)).toEqual({ status: 'paid', refunded: null, active: true });
      expect(raised().join()).toContain('A charge other than the purchase was disputed');
    },
  );

  it('uses an expanded order only when the event omits the transaction id', async () => {
    const { payment, requestId, charge, s } = await subscribed();
    const checkout = payment.providerCheckoutId;
    const order = { id: 'ord_renewal' };
    await deliver('dispute.created', { checkout, transaction: { order } });
    expect(raised()).toEqual([
      `A charge other than the purchase was disputed: payment ${payment.id}, order ord_renewal`,
    ]);
    alerts.mockClear();
    await deliver('dispute.created', { checkout, order, transaction: charge.id });
    expect(raised()).toEqual([]);
    expect(await state(s, requestId)).toEqual({ status: 'paid', refunded: null, active: true });
  });

  const untold = (payment: Payment, type: string, extra: object) =>
    deliver(type, {
      id: `${type}_untold_${payment.requestId}`,
      checkout: { id: payment.providerCheckoutId, request_id: payment.requestId },
      metadata: { requestId: payment.requestId },
      ...extra,
    });

  it.each(['refund.created', 'dispute.created'])(
    'checks the purchase for %s without an order or transaction, including held purchases',
    async (type) => {
      for (const charged of [undefined, 100]) {
        const { payment, requestId, amount, list } = await subscribed(charged);
        const purchase = () => t.db.payment.findUniqueOrThrow({ where: { requestId } });
        const subscription = () =>
          t.db.studioSubscription.findFirstOrThrow({
            where: { purchaseRequestId: requestId },
          });
        const before = await purchase();
        const sub = await subscription();
        expect(before.status).toBe(charged ? 'held' : 'paid');
        alerts.mockClear();
        list.mockClear();
        await untold(payment, type, { refund_amount: charged ?? amount, refund_currency: 'USD' });
        expect(list).toHaveBeenCalledOnce();
        expect(await purchase()).toEqual(before);
        expect(await subscription()).toEqual(sub);
        expect(raised()).toEqual([]);
      }
    },
  );

  it('settles a second half when a later copy names the order and the record catches up', async () => {
    const b = await subscribed();
    const { requestId, payment, amount, list, charge } = b;
    const half = Math.floor(amount / 2);
    const first = { id: 'ref_first_' + requestId, refund_amount: half, refund_currency: 'USD' };
    const second = { ...first, id: 'ref_second_' + requestId, refund_amount: amount - half };
    list.mockResolvedValue([{ ...charge, status: 'partialRefund', refunded_amount: half }]);
    await reversal(b, first);
    await untold(payment, 'refund.created', second);
    expect(await state(b.s, requestId)).toMatchObject({ status: 'paid', refunded: half });
    list.mockResolvedValue([{ ...charge, status: 'refunded', refunded_amount: amount }]);
    await reversal(b, second);
    expect(await state(b.s, requestId)).toMatchObject({ status: 'refunded', refunded: amount });
  });
});

describe('two events for a payment whose wedding has just gone', () => {
  it('wait for each other on the payment itself', async () => {
    const b = await bought();
    const read = await t.db.payment.findUniqueOrThrow({ where: { requestId: b.requestId } });
    // Read before the wedding was deleted: the lock on it then matches no row.
    const stale = { ...read, weddingId: `gone_${read.id}` };
    const effects = t.app.get(PaymentEffects) as unknown as {
      lockOwner(payment: Payment, tx: Tx): Promise<Payment | null>;
    };
    await t.db.$transaction(async (tx) => {
      await effects.lockOwner(stale, tx);
      // Another event, on another connection, cannot take the payment meanwhile.
      await expect(
        t.db.$queryRaw`SELECT 1 FROM "Payment" WHERE "id" = ${read.id} FOR UPDATE NOWAIT`,
      ).rejects.toThrow();
    });
  });
});

const daily = () => t.app.get(Reconciliation).run(new Date());

it('shows partial money once, then the full amount including tax despite stale copies', async () => {
  const b = await bought();
  expect((await seen(b)).refunded).toBeNull();
  b.record(1200);
  await Promise.all([b.signal(), b.signal()]);
  expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(1200), plan: 'couple_full' });
  b.record(500);
  await b.signal();
  expect(await recorded(b, 'billing.partially_refunded')).toBe(1);
  expect((await seen(b)).refunded).toEqual(sum(1200));
  b.record(5000);
  await deliver('refund.created', { checkout: b.checkout });
  await b.signal();
  expect(await seen(b)).toEqual({
    status: 'refunded',
    refunded: sum(CHARGED),
    plan: 'couple_free',
  });
  expect(await recorded(b, 'billing.refunded')).toBe(1);
});

it('reports a positive refund smaller than one local minor unit once', async () => {
  const b = await bought();
  b.record(1, { amount_paid: 5000, currency: 'EUR' });
  await b.signal();
  await daily();
  const payment = await t.db.payment.findUniqueOrThrow({ where: { requestId: b.requestId } });
  expect(raised()).toEqual(['Cannot convert partial refund for payment ' + payment.id]);
  expect(await seen(b)).toEqual({ status: 'paid', refunded: null, plan: 'couple_full' });
});

it('converts the cumulative share once from the buyer’s currency', async () => {
  const b = await bought();
  const euro = { amount_paid: 4400, currency: 'EUR' };
  b.record(1000, euro);
  await b.signal();
  expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(1090), plan: 'couple_full' });
  b.record(4399, euro);
  await b.signal();
  expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(4795), plan: 'couple_full' });
  b.record(4400, { ...euro, status: 'refunded' });
  await b.signal();
  expect(await seen(b)).toEqual({
    status: 'refunded',
    refunded: sum(CHARGED),
    plan: 'couple_free',
  });
});

it('alerts when no payment can be found and checks a later copy by request id', async () => {
  const b = await bought();
  b.record(CHARGED);
  await deliver('refund.created', { id: 'ref_lost' });
  expect(raised().join()).toContain('A charge with no purchase was refunded');
  expect((await seen(b)).plan).toBe('couple_full');
  await deliver('refund.created', { id: 'ref_lost', metadata: { requestId: b.requestId } });
  expect((await seen(b)).plan).toBe('couple_free');
});

it.each(['offline', 'paid', 'unreadable', 'wrong order'])(
  'recovers a committed webhook when the transaction search is %s',
  async (state) => {
    const b = await bought();
    const eventId = 'evt_' + b.requestId;
    const committed: boolean[] = [];
    if (state === 'offline')
      b.list.mockImplementation(async () => {
        const event = await t.db.webhookEvent.findFirst({ where: { eventId } });
        committed.push(event?.processedAt instanceof Date);
        throw new Error('down');
      });
    if (state === 'unreadable') b.record(CHARGED, { amount_paid: null });
    if (state === 'wrong order') {
      const row = b.record(CHARGED);
      const page = vi.spyOn(fake, 'transactionPage').mockResolvedValue({
        items: [{ ...row, order: 'other' }],
        pagination: {
          current_page: 1,
          prev_page: null,
          next_page: null,
          total_pages: 1,
          total_records: 1,
        },
      });
      onTestFinished(() => page.mockRestore());
    }
    const signal = () =>
      deliver(
        'refund.created',
        {
          transaction: {
            id: b.id,
            status: 'refunded',
            amount_paid: CHARGED,
            refunded_amount: CHARGED,
          },
        },
        eventId,
      );
    await signal();
    await b.signal();
    if (state === 'offline') expect(committed).toEqual([true, true]);
    expect(raised()).toHaveLength(state === 'paid' ? 0 : 1);
    expect(await seen(b)).toEqual({ status: 'paid', refunded: null, plan: 'couple_full' });
    if (state === 'wrong order') vi.mocked(fake.transactionPage).mockRestore();
    b.record(CHARGED);
    await signal();
    expect((await seen(b)).status).toBe('paid');
    await daily();
    expect((await seen(b)).status).toBe('refunded');
    expect(await recorded(b, 'billing.refunded')).toBe(1);
  },
);

it('grows a partial refund after a dispute without restoring access or repeating activity', async () => {
  const b = await bought();
  b.record(0, { status: 'chargedBack' });
  await b.signal();
  for (const amount of [1000, 1500, 1200]) {
    b.record(amount);
    await Promise.all([b.signal(), daily()]);
    expect(await seen(b)).toEqual({
      status: 'disputed',
      refunded: sum(amount === 1000 ? 1000 : 1500),
      plan: 'couple_free',
    });
  }
  b.record(0, { status: 'chargeback' });
  await daily();
  expect(await recorded(b, 'billing.disputed')).toBe(1);
  expect(await recorded(b, 'billing.partially_refunded')).toBe(2);
  expect((await seen(b)).refunded).toEqual(sum(1500));
});

it('records a chargeback once even with the full amount returned, and never reopens a refund', async () => {
  const b = await bought();
  b.record(CHARGED, { status: 'chargedBack' });
  await Promise.all([b.signal(), daily()]);
  await deliver('dispute.created', { order: b.order });
  expect(await seen(b)).toEqual({ status: 'disputed', refunded: null, plan: 'couple_free' });
  expect(await recorded(b, 'billing.disputed')).toBe(1);
  b.record(CHARGED);
  await Promise.all([b.signal(), daily()]);
  b.record(CHARGED, { status: 'chargeback' });
  await daily();
  expect((await seen(b)).status).toBe('refunded');
  expect(await recorded(b, 'billing.refunded')).toBe(1);
});

it.each([PRICE, CHARGED])(
  'recovers checkout before an early refund of %i with tax',
  async (amount) => {
    const f = await couple(t, 'early-' + amount + '@example.test');
    const { requestId } = await ok(
      f.client.post<CheckoutDto>(f.base + '/billing/checkout', {}),
      201,
    );
    const payment = await t.db.payment.findUniqueOrThrow({ where: { requestId } });
    const order = 'ord_' + requestId;
    const id = 'tran_' + requestId;
    const full = amount === CHARGED;
    const list = vi.spyOn(fake, 'transactions').mockResolvedValue([
      {
        id,
        order,
        currency: 'USD',
        amount_paid: CHARGED,
        refunded_amount: amount,
        status: full ? 'refunded' : 'partialRefund',
      },
    ]);
    const checkout = {
      id: payment.providerCheckoutId!,
      status: 'completed',
      request_id: requestId,
      order: {
        id: order,
        transaction: id,
        amount: PRICE,
        amount_paid: CHARGED,
        tax_amount: 897,
        currency: 'USD',
      },
    };
    const read = vi.spyOn(fake, 'getCheckout').mockResolvedValue(checkout);
    onTestFinished(() => {
      read.mockRestore();
      list.mockRestore();
    });
    await reversal({ requestId, order }, { transaction: { id, status: 'refunded' } });
    expect(await t.db.payment.findUniqueOrThrow({ where: { requestId } })).toEqual(payment);
    expect(read).not.toHaveBeenCalled();
    await daily();
    await deliver('checkout.completed', checkout);
    const b = { f, requestId, order };
    expect(await seen(b)).toEqual({
      status: full ? 'refunded' : 'paid',
      refunded: sum(amount),
      plan: full ? 'couple_free' : 'couple_full',
    });
    expect(await recorded(b, 'billing.paid')).toBe(1);
  },
);

it.each(['accept', 'refund'])('serializes accept.cli and a refund with %s first', async (first) => {
  const b = await bought(true);
  b.record(CHARGED);
  // Both calls must have read "held" before the first one releases the wedding lock.
  const effects = t.app.get(PaymentEffects) as unknown as {
    lockOwner(payment: Payment, tx: Tx): Promise<Payment | null>;
  };
  const lock = effects.lockOwner.bind(effects);
  let locked!: () => void, waiting!: () => void;
  const acquired = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const second = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  const spy = vi
    .spyOn(effects, 'lockOwner')
    .mockImplementationOnce(async (payment, tx) => {
      const current = await lock(payment, tx);
      locked();
      await second;
      return current;
    })
    .mockImplementationOnce((payment, tx) => {
      waiting();
      return lock(payment, tx);
    });
  onTestFinished(() => spy.mockRestore());
  const accept = () => t.app.get(Reconciliation).accept(b.requestId);
  const result = async () =>
    accept().then(
      () => 'accepted',
      (e) => e.code,
    );
  const accepting = first === 'accept' ? result() : acquired.then(result);
  const reversing = first === 'refund' ? b.signal() : acquired.then(() => b.signal());
  const [outcome] = await Promise.all([accepting, reversing]);
  expect(outcome).toBe(first === 'accept' ? 'accepted' : 'conflict');
  expect((await seen(b)).status).toBe('refunded');
  expect(await recorded(b, 'billing.refunded')).toBe(1);
  expect(await recorded(b, 'billing.accepted')).toBe(first === 'accept' ? 1 : 0);
  await expect(accept()).rejects.toMatchObject({ code: 'conflict' });
});

it('ignores a partial answer that arrives after daily settlement', async () => {
  const b = await bought();
  const part = b.record(1200);
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  b.list.mockImplementationOnce(async () => {
    await paused;
    return [part];
  });
  const delayed = b.signal();
  await vi.waitFor(() => expect(b.list).toHaveBeenCalledOnce());
  b.record(CHARGED);
  await daily();
  resume();
  await delayed;
  expect(await seen(b)).toEqual({
    status: 'refunded',
    refunded: sum(CHARGED),
    plan: 'couple_free',
  });
  expect(await recorded(b, 'billing.partially_refunded')).toBe(0);
});

describe('refund signals after a checkout without a transaction id', () => {
  const buy = () => bought(false, true);
  const paid = (amount: number | null) => ({
    status: 'paid',
    refunded: amount === null ? null : sum(amount),
    plan: 'couple_full',
  });
  const full = { status: 'refunded', refunded: sum(CHARGED), plan: 'couple_free' };
  const half = 2398;

  it.each(['stale copy', 'full refund'])(
    'shows the partial total and tax through a %s',
    async (next) => {
      const b = await buy();
      expect((await seen(b)).refunded).toBeNull();
      const refund = (now: number, total: number) => {
        const transaction = b.record(total, { amount: PRICE });
        return reversal(b, {
          id: 'ref_' + now,
          refund_amount: now,
          refund_currency: 'USD',
          transaction,
        });
      };
      await refund(1200, 1200);
      expect(await seen(b)).toEqual(paid(1200));
      if (next === 'stale copy') {
        await refund(500, 1700);
        await refund(1200, 1200);
        expect(await seen(b)).toEqual(paid(1700));
      } else {
        await refund(CHARGED - 1200, CHARGED);
        expect(await seen(b)).toEqual(full);
      }
    },
  );

  it('follows separate refunds without totals, a duplicate event and an overpayment', async () => {
    const b = await buy();
    const signal = (id: string, now: number, eventId?: string) =>
      reversal(b, { id, refund_amount: now, refund_currency: 'USD' }, eventId);
    b.record(400);
    await signal('ref_a', 400, 'evt_a_' + b.requestId);
    await signal('ref_copy', 400, 'evt_a_' + b.requestId);
    b.record(600);
    await signal('ref_b', 200, 'evt_b_' + b.requestId);
    expect(await seen(b)).toEqual(paid(600));
    b.record(5000);
    await signal('ref_c', 5000);
    await signal('ref_d', 5000);
    expect(await seen(b)).toEqual(full);
  });

  it('leaves out money returned on a different order', async () => {
    const b = await buy();
    await reversal(
      { ...b, order: b.order + '_renewal' },
      {
        id: 'ref_else',
        refund_amount: 1200,
        refund_currency: 'USD',
      },
    );
    expect(await seen(b)).toEqual(paid(null));
    expect(raised().join()).toContain('A charge other than the purchase was refunded');
  });

  it.each([
    [400, 2, false],
    [400, 2, true],
    [half, 3, false],
    [half, 3, true],
  ] as const)(
    'counts %i once across %i event ids (concurrent=%s)',
    async (amount, count, concurrent) => {
      const b = await buy();
      b.record(amount);
      const copy = (n: number) =>
        reversal(
          b,
          {
            id: 'ref_once_' + b.requestId,
            refund_amount: amount,
            refund_currency: 'USD',
          },
          'evt_' + n + b.requestId,
        );
      const copies = Array.from({ length: count }, (_, i) => i);
      if (concurrent) await Promise.all(copies.map(copy));
      else for (const n of copies) await copy(n);
      expect(await seen(b)).toEqual(paid(amount));
      expect(await recorded(b, 'billing.partially_refunded')).toBe(1);
      expect(raised()).toEqual([]);
    },
  );

  it('finds the second half on redelivery after a copy that named no purchase', async () => {
    const b = await buy();
    b.record(half);
    await reversal(b, { id: 'ref_a', refund_amount: half, refund_currency: 'USD' });
    const second = { id: 'ref_b', refund_amount: CHARGED - half, refund_currency: 'USD' };
    b.record(CHARGED);
    await deliver('refund.created', second);
    expect(await seen(b)).toEqual(paid(half));
    expect(raised().join()).toContain('A charge with no purchase was refunded');
    await reversal(b, second);
    expect(await seen(b)).toEqual(full);
    expect(await recorded(b, 'billing.refunded')).toBe(1);
  });

  it('records both steps when simultaneous halves see successive transaction totals', async () => {
    const b = await buy();
    const first = b.record(half);
    const last = b.record(CHARGED);
    b.list.mockResolvedValueOnce([first]).mockImplementationOnce(async () => {
      await vi.waitFor(async () => expect(await recorded(b, 'billing.partially_refunded')).toBe(1));
      return [last];
    });
    await Promise.all([
      reversal(b, { id: 'ref_x', refund_amount: half, refund_currency: 'USD' }),
      reversal(b, { id: 'ref_y', refund_amount: CHARGED - half, refund_currency: 'USD' }),
    ]);
    expect(await seen(b)).toEqual(full);
    expect(await recorded(b, 'billing.partially_refunded')).toBe(1);
    expect(await recorded(b, 'billing.refunded')).toBe(1);
  });

  it.each([
    { refund_amount: CHARGED },
    { refund_amount: 9000, refund_currency: 'EUR' },
    { refund_amount: CHARGED, transaction: 'tran_x' },
    { refund_currency: 'USD' },
    {},
  ])('keeps a paid transaction for an incomplete or foreign signal %j', async (signal) => {
    const b = await buy();
    await reversal(b, { id: 'ref_sparse', ...signal });
    expect(await seen(b)).toEqual(paid(null));
    expect(b.list).toHaveBeenCalled();
  });

  it.each([
    [1000, 3400],
    [1000, 1007, 2393],
  ])('converts the cumulative euro refund starting at %i then %i', async (...parts: number[]) => {
    const b = await buy();
    const transaction = { id: b.id, order: b.order, amount_paid: 4400, currency: 'EUR' };
    let total = 0;
    for (const now of parts) {
      total += now;
      b.record(total, { ...transaction, status: total === 4400 ? 'refunded' : 'partialRefund' });
      await reversal(b, {
        id: 'ref_eur_' + now,
        refund_amount: now,
        refund_currency: 'EUR',
        transaction,
      });
      if (total === 1000) expect(await seen(b)).toEqual(paid(1090));
      if (total === 2007) expect(await seen(b)).toEqual(paid(2188));
    }
    expect(await seen(b)).toEqual(full);
    expect(raised()).toEqual([]);
  });

  it('finds the whole refund by checkout id alone', async () => {
    const b = await buy();
    b.record(CHARGED);
    await deliver('refund.created', {
      id: 'ref_checkout_' + b.requestId,
      refund_amount: CHARGED,
      refund_currency: 'USD',
      checkout: b.checkout,
    });
    expect(await seen(b)).toEqual(full);
  });

  it('finds both refunds with an unexpanded transaction', async () => {
    const b = await buy();
    const byId = (now: number) =>
      reversal(b, {
        id: 'ref_' + now,
        refund_amount: now,
        refund_currency: 'USD',
        transaction: b.id,
      });
    b.record(1000);
    await byId(1000);
    expect(await seen(b)).toEqual(paid(1000));
    b.record(CHARGED);
    await byId(CHARGED - 1000);
    expect(await seen(b)).toEqual(full);
  });
});

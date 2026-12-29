/** How much of a payment has gone back, as the provider's events tell it. */
import type { CheckoutDto, StudioBillingDto, WeddingBillingDto } from '@wp/core/contracts/billing';
import type { Payment } from '@wp/db';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { REPORTER } from '../../src/infra/tokens.js';
import type { Tx } from '../../src/infra/transaction.js';
import { PaymentEffects } from '../../src/modules/billing/effects.js';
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

async function bought(): Promise<Bought> {
  serial += 1;
  const f = await couple(t, `refunds${serial}@example.test`);
  const { requestId } = await ok(f.client.post<CheckoutDto>(`${f.base}/billing/checkout`, {}), 201);
  const payment = await t.db.payment.findUniqueOrThrow({ where: { requestId } });
  const order = `ord_${requestId}`;
  await deliver('checkout.completed', {
    id: payment.providerCheckoutId,
    request_id: requestId,
    status: 'completed',
    product: { id: payment.providerProductId },
    order: { id: order, amount: PRICE, amount_paid: CHARGED, tax_amount: 897, currency: 'USD' },
    metadata: { requestId },
  });
  return { f, requestId, order };
}

/** A refund or dispute of the purchase's order, with the given facts. */
const reversal = (
  { requestId, order }: Pick<Bought, 'requestId' | 'order'>,
  object: object,
  eventId?: string,
  type = 'refund.created',
) => deliver(type, { order, metadata: { requestId }, ...object }, eventId);

/**
 * `total` is what the transaction says has gone back altogether; `now` is this refund, in
 * `currency` (none when null).
 */
function refund(
  b: Bought,
  { now, total, currency = 'USD' }: { now: number; total?: number; currency?: string | null },
  eventId?: string,
) {
  const { requestId, order } = b;
  serial += 1;
  return reversal(
    b,
    {
      id: `ref_${serial}`,
      refund_amount: now,
      ...(currency === null ? {} : { refund_currency: currency }),
      ...(total === undefined
        ? {}
        : {
            transaction: {
              id: `tran_${requestId}`,
              order,
              status: total >= CHARGED ? 'refunded' : 'partialRefund',
              amount: PRICE,
              amount_paid: CHARGED,
              refunded_amount: total,
            },
          }),
    },
    eventId,
  );
}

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

describe('the refunded sum', () => {
  it('is nothing until money goes back', async () => {
    expect((await seen(await bought())).refunded).toBeNull();
  });

  it('is shown after a partial refund, and the purchase stays', async () => {
    const b = await bought();
    await refund(b, { now: 1_200, total: 1_200 });
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(1_200), plan: 'couple_full' });
  });

  it('follows the total of the transaction, whatever order the events come in', async () => {
    const b = await bought();
    await refund(b, { now: 500, total: 1_700 });
    await refund(b, { now: 1_200, total: 1_200 });
    expect((await seen(b)).refunded).toEqual(sum(1_700));
  });

  it('adds refunds that bring no total, each event once', async () => {
    const b = await bought();
    await refund(b, { now: 400 }, `evt_a_${b.requestId}`);
    await refund(b, { now: 400 }, `evt_a_${b.requestId}`);
    await refund(b, { now: 200 }, `evt_b_${b.requestId}`);
    expect((await seen(b)).refunded).toEqual(sum(600));
  });

  it('never exceeds what was paid', async () => {
    const b = await bought();
    await refund(b, { now: 5_000 });
    await refund(b, { now: 5_000 });
    expect((await seen(b)).refunded).toEqual(sum(CHARGED));
  });

  it('is the whole charge, tax included, after a full refund', async () => {
    const b = await bought();
    await refund(b, { now: 1_200, total: 1_200 });
    await refund(b, { now: CHARGED - 1_200, total: CHARGED });
    expect(await seen(b)).toEqual({
      status: 'refunded',
      refunded: sum(CHARGED),
      plan: 'couple_free',
    });
  });

  it('leaves out money returned for another charge', async () => {
    const b = await bought();
    await refund({ ...b, order: `${b.order}_renewal` }, { now: 1_200 });
    expect((await seen(b)).refunded).toBeNull();
  });
});

describe('one refund', () => {
  const once = (b: Bought, eventId: string) =>
    reversal(
      b,
      { id: `ref_once_${b.requestId}`, refund_amount: 400, refund_currency: 'USD' },
      eventId,
    );

  it('is counted once when the provider sends it again under another event id', async () => {
    const b = await bought();
    await once(b, `evt_a_${b.requestId}`);
    await once(b, `evt_b_${b.requestId}`);
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(400), plan: 'couple_full' });
  });

  it('is counted once when two copies arrive at the same time', async () => {
    const b = await bought();
    await Promise.all([once(b, `evt_a_${b.requestId}`), once(b, `evt_b_${b.requestId}`)]);
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(400), plan: 'couple_full' });
  });
});

describe('a refund sent again under a new event id', () => {
  const HALF = 2_398;
  /** A refund in our currency that names the purchase, or nothing at all when `bare`. */
  const copy = (b: Bought, id: string, now: number, eventId: string, bare = false) => {
    const object = { id: `${id}_${b.requestId}`, refund_amount: now, refund_currency: 'USD' };
    return bare ? deliver('refund.created', object, eventId) : reversal(b, object, eventId);
  };

  it('is added up when its first copy found no purchase', async () => {
    const b = await bought();
    await copy(b, 'ref_a', HALF, `evt_a_${b.requestId}`);
    // The first copy of the second half names nothing, so it changes nothing.
    await copy(b, 'ref_b', CHARGED - HALF, `evt_b1_${b.requestId}`, true);
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(HALF), plan: 'couple_full' });
    expect(raised().join()).toContain('A charge with no purchase was refunded');

    await copy(b, 'ref_b', CHARGED - HALF, `evt_b2_${b.requestId}`);
    expect(await seen(b)).toEqual({
      status: 'refunded',
      refunded: sum(CHARGED),
      plan: 'couple_free',
    });
    expect(await recorded(b, 'billing.refunded')).toBe(1);
  });

  it('never takes the plan when one half is sent again and again', async () => {
    const b = await bought();
    for (const n of [1, 2, 3]) await copy(b, 'ref_half', HALF, `evt_${n}_${b.requestId}`);
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(HALF), plan: 'couple_full' });
    expect(await recorded(b, 'billing.partially_refunded')).toBe(1);
    expect(raised().join()).not.toContain('may add up');
  });

  it('never takes the plan when copies of one half arrive at the same time', async () => {
    const b = await bought();
    await Promise.all([1, 2, 3].map((n) => copy(b, 'ref_half', HALF, `evt_${n}_${b.requestId}`)));
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(HALF), plan: 'couple_full' });
    expect(await recorded(b, 'billing.partially_refunded')).toBe(1);
  });

  it('two different halves at the same time take the plan, recorded once', async () => {
    const b = await bought();
    await Promise.all([
      copy(b, 'ref_x', HALF, `evt_x_${b.requestId}`),
      copy(b, 'ref_y', CHARGED - HALF, `evt_y_${b.requestId}`),
    ]);
    expect(await seen(b)).toEqual({
      status: 'refunded',
      refunded: sum(CHARGED),
      plan: 'couple_free',
    });
    expect(await recorded(b, 'billing.refunded')).toBe(1);
    expect(await recorded(b, 'billing.partially_refunded')).toBe(1);
  });
});

describe('a refund that cannot be compared with what was paid', () => {
  it('keeps the plan and tells the operator when its currency is not given', async () => {
    const b = await bought();
    await refund(b, { now: CHARGED, currency: null });
    expect(await seen(b)).toEqual({ status: 'paid', refunded: null, plan: 'couple_full' });
    expect(raised().join()).toContain('cannot be compared');
  });

  it('keeps the plan when it is in another currency and the transaction is not given', async () => {
    const b = await bought();
    await refund(b, { now: 9_000, currency: 'EUR' });
    expect(await seen(b)).toEqual({ status: 'paid', refunded: null, plan: 'couple_full' });
    expect(raised().join()).toContain('cannot be compared');
  });

  it('keeps the plan when the transaction is only an id and the currency is not given', async () => {
    const b = await bought();
    await reversal(b, {
      id: `ref_id_${b.requestId}`,
      refund_amount: CHARGED,
      transaction: 'tran_x',
    });
    expect(await seen(b)).toEqual({ status: 'paid', refunded: null, plan: 'couple_full' });
    expect(raised().join()).toContain('cannot be compared');
  });
});

describe("a refund in the buyer's currency", () => {
  /** The buyer paid 44.00 EUR for our 47.97 USD; the transaction states no running total. */
  const inEuro = (b: Bought, now: number) =>
    reversal(b, {
      id: `ref_eur_${now}_${b.requestId}`,
      refund_amount: now,
      refund_currency: 'EUR',
      transaction: {
        id: `tran_${b.requestId}`,
        order: b.order,
        amount_paid: 4_400,
        currency: 'EUR',
      },
    });

  it('keeps the same share of our sum, and takes the plan once it all went back', async () => {
    const b = await bought();
    await inEuro(b, 1_000);
    // 47.97 × 10 / 44, rounded down.
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(1_090), plan: 'couple_full' });
    await inEuro(b, 3_400);
    // The two shares fall a cent short by rounding alone: full, so all that was paid is shown.
    expect(await seen(b)).toEqual({
      status: 'refunded',
      refunded: sum(CHARGED),
      plan: 'couple_free',
    });
    expect(raised().join()).not.toContain('cannot be compared');
  });
});

describe("refunds in the buyer's currency added up", () => {
  it('leave one unit of rounding to each converted share', async () => {
    const b = await bought();
    const part = (now: number) =>
      reversal(b, {
        id: `ref_part_${now}_${b.requestId}`,
        refund_amount: now,
        refund_currency: 'EUR',
        transaction: {
          id: `tran_${b.requestId}`,
          order: b.order,
          amount_paid: 4_400,
          currency: 'EUR',
        },
      });
    await part(1_000);
    await part(1_007);
    // 1090 + 1097 so far; the last share, 2608, brings 4795: two short by rounding alone.
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(2_187), plan: 'couple_full' });
    await part(2_393);
    expect(await seen(b)).toEqual({
      status: 'refunded',
      refunded: sum(CHARGED),
      plan: 'couple_free',
    });
  });
});

describe('a refund that names the checkout by its id alone', () => {
  it('finds the purchase', async () => {
    const b = await bought();
    const { providerCheckoutId } = await t.db.payment.findUniqueOrThrow({
      where: { requestId: b.requestId },
    });
    await deliver('refund.created', {
      id: `ref_checkout_${b.requestId}`,
      refund_amount: CHARGED,
      refund_currency: 'USD',
      checkout: providerCheckoutId,
    });
    expect(await seen(b)).toMatchObject({ status: 'refunded', plan: 'couple_free' });
  });
});

describe('a transaction given as its id alone', () => {
  it('adds a refund in our currency, and takes the plan once it all went back', async () => {
    const b = await bought();
    const byId = (now: number) =>
      reversal(b, {
        id: `ref_${now}_${b.requestId}`,
        refund_amount: now,
        refund_currency: 'USD',
        transaction: `tran_${b.requestId}`,
      });
    await byId(1_000);
    expect(await seen(b)).toEqual({ status: 'paid', refunded: sum(1_000), plan: 'couple_full' });
    await byId(CHARGED - 1_000);
    expect(await seen(b)).toEqual({
      status: 'refunded',
      refunded: sum(CHARGED),
      plan: 'couple_free',
    });
  });
});

describe('money returned for a renewal of a studio subscription', () => {
  const DAY = 86_400_000;

  /** A paid studio subscription, or a held one when its order charged only `charged`. */
  async function subscribed(charged?: number) {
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
      order: { id: order, amount: charged ?? payment.amountMinor, currency: 'USD' },
      subscription: {
        id: `sub_${requestId}`,
        product: payment.providerProductId,
        status: 'active',
        current_period_end_date: new Date(Date.now() + 30 * DAY).toISOString(),
        metadata: { requestId, studioId: s.studioId },
      },
      metadata: { requestId },
    });
    // A renewal carries the purchase's checkout and metadata; only its order is its own.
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
    return { s, requestId, order, payment, amount: payment.amountMinor, renewal };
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
    const { s, requestId, amount, renewal } = await subscribed();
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

  it('leaves the purchase paid and the subscription running after a dispute', async () => {
    const { s, requestId, renewal } = await subscribed();
    await renewal('dispute.created');
    expect(await state(s, requestId)).toEqual({ status: 'paid', refunded: null, active: true });
    expect(raised().join()).toContain('A charge other than the purchase was disputed');
  });

  /** A refund or dispute that names the purchase's checkout but no order: either charge. */
  const untold = (payment: Payment, type: string, extra: object = {}) =>
    deliver(type, {
      id: `${type}_untold_${payment.requestId}`,
      checkout: { id: payment.providerCheckoutId, request_id: payment.requestId },
      metadata: { requestId: payment.requestId },
      ...extra,
    });

  it.each([
    ['refund.created', 'refunded'],
    ['dispute.created', 'disputed'],
  ])('changes nothing and says so when the charge of a %s cannot be told', async (type, taken) => {
    const { s, requestId, payment, amount } = await subscribed();
    await untold(payment, type, { refund_amount: amount, refund_currency: 'USD' });
    expect(await state(s, requestId)).toEqual({ status: 'paid', refunded: null, active: true });
    const message = raised().find((text) => text.startsWith('Cannot tell'));
    expect(message).toBe(
      `Cannot tell which charge was ${taken}: payment ${payment.id}, order unknown; ` +
        `nothing was changed, check it at the provider`,
    );
    expect(raised().join()).not.toContain('A charge other than the purchase');
  });

  it.each([
    ['refund.created', 'refunded'],
    ['dispute.created', 'disputed'],
  ])(
    'asks to check a held subscription when the charge of a %s cannot be told',
    async (type, taken) => {
      const { requestId, payment } = await subscribed(100);
      const held = await t.db.payment.findUniqueOrThrow({ where: { requestId } });
      expect(held.status).toBe('held');
      const before = await t.db.studioSubscription.findFirstOrThrow({
        where: { purchaseRequestId: requestId },
      });
      await untold(payment, type, { refund_amount: 100, refund_currency: 'USD' });
      expect(await t.db.payment.findUniqueOrThrow({ where: { requestId } })).toEqual(held);
      expect(
        await t.db.studioSubscription.findFirstOrThrow({ where: { purchaseRequestId: requestId } }),
      ).toEqual(before);
      expect(raised().find((text) => text.startsWith('Cannot tell'))).toBe(
        `Cannot tell which charge was ${taken}: payment ${payment.id}, order unknown; ` +
          `nothing was changed, check it at the provider; ` +
          `it is held: check whether its subscription is still charged`,
      );
    },
  );

  it('adds a refund whose first copy could not be told once a copy names the order', async () => {
    const { requestId, order, payment } = await subscribed();
    const paid = payment.paidAmountMinor ?? payment.amountMinor;
    const half = Math.floor(paid / 2);
    const named = (id: string, now: number) =>
      reversal(
        { requestId, order },
        { id: `${id}_${requestId}`, refund_amount: now, refund_currency: 'USD' },
      );
    await named('ref_first', half);
    await untold(payment, 'refund.created', {
      id: `ref_second_${requestId}`,
      refund_amount: paid - half,
      refund_currency: 'USD',
    });
    expect(await t.db.payment.findUniqueOrThrow({ where: { requestId } })).toMatchObject({
      status: 'paid',
      refundedAmountMinor: half,
    });
    await named('ref_second', paid - half);
    expect(await t.db.payment.findUniqueOrThrow({ where: { requestId } })).toMatchObject({
      status: 'refunded',
      refundedAmountMinor: paid,
    });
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

import type { WeddingBillingDto } from '@wp/core/contracts/billing';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { REPORTER } from '../../src/infra/tokens.js';
import { PaymentEffects } from '../../src/modules/billing/effects.js';
import { PaymentWebhooks } from '../../src/modules/billing/payment-webhooks.js';
import { Reconciliation } from '../../src/modules/billing/reconcile.js';
import type { FakePayments } from '../../src/providers/payments/fake.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
import type { ErrorReporter } from '../../src/providers/sentry.js';
import { couple, ok, type Fixture } from './fixtures.js';
import { startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let fake: FakePayments;
beforeAll(async () => {
  t = await startTestApp();
  fake = t.app.get<FakePayments>(PAYMENTS);
});
afterAll(() => t.close());
afterEach(() => void vi.restoreAllMocks());

const price = 3900;
const taxed = 4797;
const variants = ['full', 'price', 'due', 'amount', 'currency', 'order', 'transaction'] as const;
type Variant = (typeof variants)[number];
const shapes = ['single', 'total', 'paid', 'running', 'both', 'status', 'id'] as const;
type Shape = (typeof shapes)[number];

async function send(type: string, object: object) {
  const { rawBody, headers } = fake.sign(type, object);
  expect(await t.app.get(PaymentWebhooks).process(rawBody, headers)).toBe('processed');
}

async function open(f: Fixture, requestId: string) {
  const id = 'ch_' + requestId;
  const where = { requestId };
  await t.db.payment.create({
    data: {
      requestId,
      provider: 'fake',
      providerCheckoutId: id,
      weddingId: f.weddingId,
      planKey: 'couple_full',
      currency: 'USD',
      interval: 'once',
      amountMinor: price,
    },
  });
  const answer = (variant: Variant) => ({
    id: (variant === 'order' ? 'other_ord_' : 'ord_') + requestId,
    transaction: (variant === 'transaction' ? 'other_tran_' : 'tran_') + requestId,
    currency: variant === 'currency' ? 'EUR' : 'USD',
    amount: variant === 'due' ? undefined : price,
    amount_due: variant === 'due' ? price : undefined,
    amount_paid:
      variant === 'price' || variant === 'due' ? undefined : variant === 'amount' ? price : taxed,
  });
  const complete = (order: unknown, changes = {}) =>
    send('checkout.completed', {
      id,
      request_id: requestId,
      status: 'completed',
      order,
      ...changes,
    });
  const payment = () => t.db.payment.findUniqueOrThrow({ where });
  return { id, answer, complete, payment };
}

function reversal(shape: Shape, id: string, currency: string, amount_paid: number, full: boolean) {
  const partial = Math.min(price, amount_paid - 1);
  const single = {
    refund_amount: full ? amount_paid - partial : partial,
    refund_currency: currency,
  };
  const total = { refunded_amount: full ? amount_paid : partial };
  const transaction = { id, currency, amount_paid };
  const status = full ? 'refunded' : 'partialRefund';
  return {
    single: { transaction: id, ...single },
    total: { transaction: { id, currency, ...total } },
    paid: { transaction, ...single },
    running: { transaction: { ...transaction, ...total } },
    both: { transaction: { ...transaction, ...total }, ...single },
    status: { transaction: { id, status } },
    id: { transaction: id },
  }[shape];
}

it.each(shapes)(
  'keeps every partial and settles every full refund across 49 checkout pairs (%s)',
  { timeout: 60_000 },
  async (shape) => {
    const f = await couple(t, shape + '@example.test');
    const listed = vi.spyOn(fake, 'transactions');
    const cases: {
      transaction: { id: string; order: string; currency: string; amount_paid: number };
      refund: (full: boolean) => Promise<void>;
      payment: Awaited<ReturnType<typeof open>>['payment'];
      key: string;
      status: string;
    }[] = [];
    for (const first of variants) {
      for (const second of variants) {
        const key = [shape, first, second].join('_');
        const { answer, complete, payment } = await open(f, key);
        const a = answer(first);
        const b = answer(second);
        await complete(a);
        await complete(b);
        // The first checkout fixes identity. A compatible reply can supply missing evidence.
        const compatible = a.transaction === b.transaction && a.id === b.id;
        const confirmed =
          a.amount_paid !== undefined ? a : compatible && b.amount_paid !== undefined ? b : null;
        const stored = await payment();
        expect(stored, key).toMatchObject({
          providerCheckoutId: 'ch_' + key,
          providerPaymentId: a.id,
          providerTransactionId: a.transaction,
          paidAmountMinor: confirmed?.amount_paid ?? null,
          paidCurrency: a.currency,
          refundedAmountMinor: null,
        });
        if (first !== 'currency') expect(stored.status, key).toBe('paid');
        // A price-only pair still has tax. For conflicting USD amounts, test the larger
        // ledger charge even when the smaller confirmation was first.
        const amount_paid =
          first === 'amount' && second === 'full' ? taxed : (confirmed?.amount_paid ?? taxed);
        const currency = a.currency;
        const transaction = { id: a.transaction, order: a.id, currency, amount_paid };
        const refund = (full: boolean) =>
          send('refund.created', {
            id: 'ref_' + key + '_' + full,
            ...reversal(shape, a.transaction, currency, amount_paid, full),
          });
        listed.mockResolvedValue([
          {
            ...transaction,
            status: 'partialRefund',
            refunded_amount: Math.min(price, amount_paid - 1),
          },
        ]);
        await refund(false);
        expect((await payment()).status, key).toBe(stored.status);
        cases.push({ transaction, refund, payment, key, status: stored.status });
      }
    }
    expect(cases).toHaveLength(49);
    const daily = async (full: boolean) => {
      listed.mockResolvedValue(
        cases.map(({ transaction }) => ({
          ...transaction,
          refunded_amount: full
            ? transaction.amount_paid
            : Math.min(price, transaction.amount_paid - 1),
          status: full ? 'refunded' : 'partialRefund',
        })),
      );
      await t.app.get(Reconciliation).run(new Date());
    };
    try {
      await daily(false);
      for (const { payment, key, status, refund } of cases) {
        expect((await payment()).status, key).toBe(status);
        await refund(true);
        expect((await payment()).status, key).toBe(status);
      }
      await daily(true);
      for (const { payment, key } of cases) expect((await payment()).status, key).toBe('refunded');
    } finally {
      listed.mockRestore();
    }
  },
);

it.each(['price', 'due'] as const)(
  'grants on %s alone and waits for the checkout total before showing a partial refund',
  async (variant) => {
    const f = await couple(t, 'sparse-' + variant + '@example.test');
    const { answer, payment, complete } = await open(f, variant);
    const order = answer(variant);
    vi.spyOn(fake, 'transactions').mockResolvedValue([
      {
        id: order.transaction,
        order: order.id,
        amount_paid: taxed,
        currency: 'USD',
        status: 'partialRefund',
        refunded_amount: price,
      },
    ]);
    await complete(order);
    const billing = () => ok(f.client.get<WeddingBillingDto>(f.base + '/billing'));
    expect(await billing()).toMatchObject({
      plan: { key: 'couple_full' },
      payments: [{ paid: null, status: 'paid' }],
    });
    const alerts = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
    try {
      await send('refund.created', {
        transaction: { id: order.transaction, currency: 'USD', refunded_amount: price },
      });
      expect(alerts).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: expect.stringContaining('Cannot convert partial') }),
      );
      expect(await payment()).toMatchObject({ status: 'paid', refundedAmountMinor: null });
      await complete(answer('full'));
      await complete({ ...order, amount_paid: price });
      expect(alerts).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('paid amount') }),
      );
      await complete({ ...order, amount_paid: taxed, currency: undefined });
      await complete(order);
      await send('refund.created', {
        transaction: { id: order.transaction, currency: 'USD', refunded_amount: price },
      });
      expect(await billing()).toMatchObject({
        plan: { key: 'couple_full' },
        payments: [
          {
            status: 'paid',
            paid: { amountMinor: taxed, currency: 'USD' },
            refunded: { amountMinor: price },
          },
        ],
      });
    } finally {
      alerts.mockRestore();
    }
  },
);

it('never borrows missing references or money from a different checkout, order or transaction', async () => {
  const f = await couple(t, 'references@example.test');
  const { answer, payment, complete, id } = await open(f, 'references');
  const order = answer('price');
  await complete({ ...order, transaction: undefined });
  await complete(answer('full'), { id: 'ch_elsewhere' });
  await complete(answer('full'), { request_id: 'req_elsewhere' });
  await complete(answer('order'));
  expect(await payment()).toMatchObject({
    providerCheckoutId: id,
    providerPaymentId: order.id,
    providerTransactionId: null,
    paidAmountMinor: null,
  });
  await complete(order);
  await complete(answer('transaction'));
  await complete(undefined);
  expect(await payment()).toMatchObject({
    providerTransactionId: order.transaction,
    paidAmountMinor: null,
  });
  vi.spyOn(fake, 'transactions').mockResolvedValue([
    {
      id: order.transaction,
      order: order.id,
      currency: 'EUR',
      amount_paid: 4400,
      refunded_amount: 4400,
      status: 'refunded',
    },
  ]);
  await send('refund.created', { transaction: { id: order.transaction, status: 'refunded' } });
  await complete(order);
  expect(await payment()).toMatchObject({ status: 'refunded', refundedAmountMinor: null });
  await complete(answer('full'));
  await complete(answer('amount'));
  expect(await payment()).toMatchObject({ paidAmountMinor: taxed, refundedAmountMinor: taxed });
});

it('rejects another request during daily transaction recovery and retries the right one', async () => {
  const f = await couple(t, 'recovery@example.test');
  const { answer, payment, complete, id } = await open(f, 'recovery');
  const order = answer('full');
  await complete({ ...order, transaction: undefined });
  const read = vi
    .spyOn(fake, 'getCheckout')
    .mockResolvedValueOnce({ id, order, request_id: 'another' })
    .mockResolvedValueOnce({ id, order, request_id: 'recovery' });
  try {
    await t.app.get(Reconciliation).run(new Date());
    expect((await payment()).providerTransactionId).toBeNull();
    await t.app.get(Reconciliation).run(new Date());
    expect((await payment()).providerTransactionId).toBe(order.transaction);
  } finally {
    read.mockRestore();
  }
});

it('keeps the plan if daily transaction recovery finds a larger charge', async () => {
  const f = await couple(t, 'recovery-amount@example.test');
  const { answer, payment, complete, id } = await open(f, 'recovery_amount');
  const order = answer('full');
  await complete({ ...answer('amount'), transaction: undefined });
  vi.spyOn(fake, 'transactions').mockResolvedValue([
    {
      id: order.transaction,
      order: order.id,
      currency: 'USD',
      amount_paid: taxed,
      refunded_amount: price,
      status: 'partialRefund',
    },
  ]);
  const read = vi
    .spyOn(fake, 'getCheckout')
    .mockResolvedValueOnce({ id, status: 'completed', order });
  const alerts = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
  try {
    await t.app.get(Reconciliation).run(new Date());
    await send('refund.created', {
      transaction: { id: order.transaction, currency: 'USD', refunded_amount: price },
    });
    expect(await payment()).toMatchObject({
      providerTransactionId: order.transaction,
      status: 'paid',
      paidAmountMinor: price,
    });
    expect(alerts).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('paid amount') }),
    );
  } finally {
    alerts.mockRestore();
    read.mockRestore();
  }
});

it.each(['webhook', 'daily'])(
  'recovers missing order and charge ids before the %s check',
  async (path) => {
    const key = 'sparse_' + path;
    const f = await couple(t, key + '@example.test');
    const { answer, payment, complete, id } = await open(f, key);
    const order = answer('full');
    await complete({ ...order, id: undefined, transaction: undefined });
    expect(await payment()).toMatchObject({
      status: 'paid',
      providerPaymentId: null,
      providerTransactionId: null,
    });
    const read = vi
      .spyOn(fake, 'getCheckout')
      .mockResolvedValue({ id, status: 'completed', order });
    vi.spyOn(fake, 'transactions').mockResolvedValue([
      {
        id: order.transaction,
        order: order.id,
        status: 'refunded',
        amount_paid: taxed,
        refunded_amount: taxed,
      },
    ]);
    if (path === 'daily') await t.app.get(Reconciliation).run(new Date());
    else await send('refund.created', { checkout: id });
    expect(read).toHaveBeenCalledWith(id);
    expect(await payment()).toMatchObject({
      status: 'refunded',
      providerPaymentId: order.id,
      providerTransactionId: order.transaction,
      refundedAmountMinor: taxed,
    });
  },
);

it.each(['amount', 'currency'] as const)(
  'uses the first confirmed total when a later checkout differs on %s',
  async (field) => {
    const key = 'earlier_' + field;
    const f = await couple(t, key + '@example.test');
    const { answer, payment, complete } = await open(f, key);
    const order = answer('price');
    await complete(order);
    const full = field === 'amount';
    const refunded_amount = full ? taxed : price;
    vi.spyOn(fake, 'transactions').mockResolvedValue([
      {
        id: order.transaction,
        order: order.id,
        currency: 'USD',
        amount_paid: taxed,
        refunded_amount,
        status: full ? 'refunded' : 'partialRefund',
      },
    ]);
    await send('refund.created', { transaction: order.transaction });
    expect(await payment()).toMatchObject({
      status: full ? 'refunded' : 'paid',
      refundedAmountMinor: null,
    });
    await complete(answer(field));
    if (!full) await t.app.get(Reconciliation).run(new Date());
    expect(await payment()).toMatchObject({
      status: full ? 'refunded' : 'paid',
      paidAmountMinor: full ? price : taxed,
      paidCurrency: 'USD',
      refundedAmountMinor: price,
    });
  },
);

it('shares checkout conflict alerts across refund webhooks and daily recovery by reason', async () => {
  const f = await couple(t, 'recovery-alerts@example.test');
  const { answer, payment, complete, id } = await open(f, 'alerts');
  const order = answer('full');
  await complete({ ...order, id: undefined });
  const saved = await payment();
  const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
  const read = vi.spyOn(fake, 'getCheckout');
  const check = async () => {
    await send('refund.created', { checkout: id });
    await t.app.get(Reconciliation).run(new Date());
    await t.app.get(Reconciliation).run(new Date());
  };
  read.mockResolvedValue({ id, status: 'completed', order, request_id: 'other' });
  await check();
  read.mockResolvedValue({ id, status: 'completed', order: answer('transaction') });
  await check();
  expect((await payment()).providerPaymentId).toBeNull();
  read.mockResolvedValue({ id, status: 'completed', order: answer('amount') });
  vi.spyOn(fake, 'transactions').mockResolvedValue([
    {
      id: order.transaction,
      order: order.id,
      status: 'paid',
      amount_paid: taxed,
      refunded_amount: 0,
    },
  ]);
  await check();
  await complete(answer('amount'));
  expect(await payment()).toMatchObject({ providerPaymentId: order.id, paidAmountMinor: taxed });
  const messages = capture.mock.calls.map(([e]) => String(e)).filter((s) => s.includes(saved.id));
  expect(messages).toEqual([
    expect.stringContaining('changed the references'),
    expect.stringContaining('changed the transaction'),
    expect.stringContaining('paid amount or currency'),
  ]);
});

it('reports an unconvertible partial once and records it when the checkout confirms the price', async () => {
  const f = await couple(t, 'foreign-part@example.test');
  const { answer, payment, complete } = await open(f, 'foreign-part');
  const order = answer('due');
  await complete(order);
  const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
  vi.spyOn(fake, 'transactions').mockResolvedValue([
    {
      id: order.transaction,
      order: order.id,
      status: 'partialRefund',
      currency: 'EUR',
      amount_paid: 4000,
      refunded_amount: 2000,
    },
  ]);
  const daily = () => t.app.get(Reconciliation).run(new Date());
  await Promise.all([send('refund.created', { transaction: order.transaction }), daily()]);
  await daily();
  const saved = await payment();
  expect(saved).toMatchObject({ status: 'paid', refundedAmountMinor: null });
  const messages = capture.mock.calls.map(([e]) => String(e)).filter((s) => s.includes(saved.id));
  expect(messages).toEqual([
    'OperatorAlert: Cannot convert partial refund for payment ' + saved.id,
  ]);
  expect((await ok(f.client.get<WeddingBillingDto>(f.base + '/billing'))).plan.key).toBe(
    'couple_full',
  );
  await complete(answer('amount'));
  await daily();
  expect(await payment()).toMatchObject({ status: 'paid', refundedAmountMinor: price / 2 });
});

it('waits for the checkout before converting a $22 refund of $44 to half of €40', async () => {
  const f = await couple(t, 'late-currency@example.test');
  const { answer, payment, complete } = await open(f, 'late_currency');
  const { id, transaction } = answer('full');
  await complete({ id, transaction });
  const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
  vi.spyOn(fake, 'transactions').mockResolvedValue([
    {
      id: transaction,
      order: id,
      status: 'partialRefund',
      currency: 'USD',
      amount_paid: 4400,
      refunded_amount: 2200,
    },
  ]);
  await send('refund.created', { transaction });
  await t.app.get(Reconciliation).run(new Date());
  const saved = await payment();
  expect(saved.refundedAmountMinor).toBeNull();
  expect(capture.mock.calls.map(([e]) => String(e)).filter((s) => s.includes(saved.id))).toEqual([
    'OperatorAlert: Cannot convert partial refund for payment ' + saved.id,
  ]);
  await complete({ id, transaction, amount_paid: 4000, currency: 'EUR' });
  await t.app.get(Reconciliation).run(new Date());
  expect(await payment()).toMatchObject({
    paidAmountMinor: 4000,
    paidCurrency: 'EUR',
    refundedAmountMinor: 2000,
  });
});

it('keeps complementary checkout facts across separate recovery reads', async () => {
  const f = await couple(t, 'split-recovery@example.test');
  const { answer, payment, complete, id } = await open(f, 'split');
  const order = answer('full');
  await complete({ ...answer('due'), id: undefined, transaction: undefined });
  const read = vi.spyOn(fake, 'getCheckout').mockResolvedValue({
    id,
    status: 'completed',
    order: { ...order, transaction: undefined },
  });
  await send('refund.created', { checkout: id });
  expect(await payment()).toMatchObject({ providerPaymentId: order.id, paidAmountMinor: taxed });
  read.mockResolvedValue({ id, status: 'completed', order: { transaction: order.transaction } });
  vi.spyOn(fake, 'transactions').mockResolvedValue([
    {
      id: order.transaction,
      order: order.id,
      status: 'refunded',
      amount_paid: taxed,
      refunded_amount: taxed,
    },
  ]);
  await t.app.get(Reconciliation).run(new Date());
  expect(await payment()).toMatchObject({ status: 'refunded', refundedAmountMinor: taxed });
});

const flags = [false, true];
const moneyCases = flags.flatMap((amount) =>
  flags.flatMap((currency) =>
    flags.flatMap((refund) =>
      ['amount', 'currency', 'both', 'contradiction'].map((brings) => ({
        amount,
        currency,
        refund,
        brings,
      })),
    ),
  ),
);

it.each(moneyCases)(
  'shows independent checkout facts with amount=$amount currency=$currency refund=$refund then $brings',
  async ({ amount, currency, refund, brings }) => {
    const key = ['money', +amount, +currency, +refund, brings].join('_');
    const f = await couple(t, key + '@example.test');
    const { complete, payment, answer } = await open(f, key);
    const { id, transaction } = answer('full');
    await complete({
      id,
      transaction,
      amount_paid: amount ? 4000 : undefined,
      currency: currency ? 'EUR' : undefined,
    });
    if (refund) {
      vi.spyOn(fake, 'transactions').mockResolvedValue([
        {
          id: transaction,
          order: id,
          status: 'partialRefund',
          amount_paid: 4000,
          refunded_amount: 2000,
          currency: amount || currency ? 'EUR' : 'USD',
        },
      ]);
      await send('refund.created', { transaction });
      expect((await payment()).refundedAmountMinor).toBe(amount ? 2000 : null);
    }
    // Contradict confirmed facts while supplying the missing ones.
    const conflict = brings === 'contradiction';
    const low = conflict && !currency && !amount;
    await complete({
      id,
      transaction,
      amount_paid:
        brings === 'currency' ? undefined : low ? 1000 : conflict && amount ? 5000 : 4000,
      currency: brings === 'amount' ? undefined : conflict && currency ? 'GBP' : 'eur',
    });
    if (refund) await t.app.get(Reconciliation).run(new Date());
    const paidAmountMinor = !amount && brings === 'currency' ? null : low ? 1000 : 4000;
    const refundedAmountMinor = refund && paidAmountMinor ? paidAmountMinor / 2 : null;
    const paidCurrency = !currency && brings === 'amount' ? null : 'EUR';
    expect(await payment()).toMatchObject({
      paidAmountMinor,
      paidCurrency,
      refundedAmountMinor,
    });
    const history = await ok(f.client.get<WeddingBillingDto>(f.base + '/billing'));
    const shown = paidCurrency ?? 'USD';
    expect(history.payments).toMatchObject([
      {
        paid: paidAmountMinor === null ? null : { amountMinor: paidAmountMinor, currency: shown },
        refunded: refundedAmountMinor
          ? { amountMinor: refundedAmountMinor, currency: shown }
          : null,
      },
    ]);
  },
);

it.each(['ord_race', 'ord_conflict'])(
  'rechecks an order filled under the lock against %s',
  async (listed) => {
    const f = await couple(t, listed + '@example.test');
    const { answer, payment, complete } = await open(f, listed);
    const order = answer('full');
    await complete({ ...order, id: undefined });
    const before = await payment();
    await complete({ ...order, id: 'ord_race' });
    const capture = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
    await t.app.get(PaymentEffects).checkCharge(before, {
      id: order.transaction,
      order: listed,
      status: 'refunded',
      amount_paid: taxed,
      refunded_amount: taxed,
    });
    const matches = listed === 'ord_race';
    expect((await payment()).status).toBe(matches ? 'refunded' : 'paid');
    expect(capture).toHaveBeenCalledTimes(matches ? 0 : 1);
  },
);

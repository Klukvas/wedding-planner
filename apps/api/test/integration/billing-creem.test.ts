/** Recorded API answers with synthetic signed events. */
import { expect, it, vi } from 'vitest';
import { Plans } from '../../src/infra/plans.js';
import { BillingAlerts } from '../../src/modules/billing/alerts.js';
import { PaymentEffects } from '../../src/modules/billing/effects.js';
import { reportInput } from '../../src/providers/report-kind.js';
import once from '../fixtures/creem/checkout-one-time-completed.json' with { type: 'json' };
import brand from '../fixtures/creem/checkout-subscription-brand.json' with { type: 'json' };
import start from '../fixtures/creem/checkout-subscription-completed.json' with { type: 'json' };
import direct from '../fixtures/creem/checkout-subscription-start-refund-case.json' with { type: 'json' };
import balance from '../fixtures/creem/subscription-balance-refunded.json' with { type: 'json' };
import pro from '../fixtures/creem/subscription-changed-pro.json' with { type: 'json' };
import downgraded from '../fixtures/creem/subscription-downgraded-start.json' with { type: 'json' };
import full from '../fixtures/creem/subscription-full-refund.json' with { type: 'json' };
import partial from '../fixtures/creem/subscription-partial-refund.json' with { type: 'json' };
import first from '../fixtures/creem/subscriptions-search-start.json' with { type: 'json' };
import downgrade from '../fixtures/creem/transactions-search-downgrade.json' with { type: 'json' };
import paid from '../fixtures/creem/transactions-search-paid.json' with { type: 'json' };
import part from '../fixtures/creem/transactions-search-partial-refund.json' with { type: 'json' };
import refunded from '../fixtures/creem/transactions-search-refunded.json' with { type: 'json' };
import { fake, own, owned, purchase, run, send, t } from './billing-creem-fixtures.js';
import { couple } from './fixtures.js';

it('keeps Start paid through Start → Pro → Start without an alert', async () => {
  const { setSub, charges, setCharges, payment, plan, alerts, cancel } = await purchase(start);
  setSub(first.items[0]!);
  setCharges(paid.items);
  await run();
  expect(await plan()).toBe('studio_start');
  setSub(pro);
  setCharges([{ ...pro.last_transaction, customer: start.customer.id }, ...paid.items]);
  await run();
  expect(await plan()).toBe('studio_pro');
  setSub(downgraded);
  setCharges(downgrade.items);
  for (let i = 0; i < 2; i++) {
    await run();
    expect(await payment()).toMatchObject({ status: 'paid', refundedAmountMinor: null });
    expect(await plan()).toBe('studio_start');
  }
  expect(charges).toHaveBeenCalledTimes(12);
  expect(cancel).not.toHaveBeenCalled();
  expect(alerts).not.toHaveBeenCalled();
});

it('keeps Start after 7000 back on Brand and closes it once after the last 2500', async () => {
  const { setSub, setCharges, cancel, payment, plan, row } = await purchase(brand);
  setSub(partial);
  setCharges(part.items);
  await run();
  expect(await payment()).toMatchObject({ status: 'paid', refundedAmountMinor: 7000 });
  expect(await plan()).toBe('studio_start');
  expect(cancel).not.toHaveBeenCalled();

  setSub(balance);
  setCharges(refunded.items);
  await run();
  expect(await payment()).toMatchObject({ status: 'refunded', refundedAmountMinor: 9500 });
  expect(await plan()).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledWith(balance.id);
  expect((await row()).status).toBe('canceled');
  await run();
  expect(await plan()).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it.each([
  ['proration', start, downgraded, downgrade.items, 'paid', 'studio_start'],
  ['purchase', direct, full, refunded.items, 'refunded', null],
] as const)(
  'waits for checkout when the %s refund arrives first',
  async (_kind, checkout, subscription, list, status, expected) => {
    const { payment, setSub, setCharges, plan, alerts, cancel } = await purchase(checkout);
    const before = await payment();
    await send('refund.created', {
      id: 'ref_early',
      transaction: subscription.last_transaction,
      checkout: checkout.id,
      order: checkout.order.id,
      metadata: checkout.metadata,
    });
    expect(await payment()).toEqual(before);
    expect(alerts).not.toHaveBeenCalled();
    alerts.mockClear();
    setSub(subscription);
    setCharges(list);
    for (let i = 0; i < 2; i++) {
      await run();
      expect(await payment()).toMatchObject({
        status,
        providerTransactionId: checkout.order.transaction,
        refundedAmountMinor: status === 'paid' ? null : 2500,
      });
      expect(await plan()).toBe(expected);
    }
    expect(cancel).toHaveBeenCalledTimes(status === 'paid' ? 0 : 1);
    if (status === 'paid') expect(alerts).not.toHaveBeenCalled();
  },
);

it.each([null, '  ', { id: '\t' }])(
  'recovers checkout transaction %j before matching a refund with a null order',
  async (transaction) => {
    const { payment, read, plan, setCharges, cancel, charges } = await purchase(direct);
    await send('checkout.completed', { ...direct, order: { ...direct.order, transaction } });
    await t.db.payment.update({
      where: { requestId: direct.request_id },
      data: { createdAt: new Date(Date.now() - 86_400_000) },
    });
    expect(await payment()).toMatchObject({
      status: 'paid',
      providerPaymentId: direct.order.id,
      providerTransactionId: null,
    });
    setCharges([{ ...own, order: null }]);
    await run();
    expect(read).toHaveBeenCalledBefore(charges);
    expect(read).toHaveBeenCalledExactlyOnceWith(direct.id);
    expect(await payment()).toMatchObject({
      providerTransactionId: direct.order.transaction,
      status: 'refunded',
      refundedAmountMinor: 2500,
    });
    expect(await plan()).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    await run();
    expect(read).toHaveBeenCalledOnce();
  },
);

it('fills the oldest 200 ids but also checks a listed refund on the 201st order', async () => {
  const { read, payment, setCharges, plan } = await purchase(direct);
  await send('checkout.completed', direct);
  await t.db.payment.createMany({
    data: Array.from({ length: 201 }, (_, i) => ({
      provider: 'fake',
      requestId: `req_${i}`,
      providerPaymentId: `ord_${i}`,
      providerCheckoutId: `ch_${i}`,
      createdAt: new Date(Date.now() - (200 - i) * 1000),
      planKey: 'studio_start',
      currency: 'USD' as const,
      interval: 'month' as const,
      amountMinor: 2500,
      status: 'paid' as const,
    })),
  });
  read.mockRejectedValueOnce(new Error('offline')).mockImplementation(async (id) => ({
    id,
    order: { id: id.replace('ch_', 'ord_'), transaction: id.replace('ch_', 'tran_') },
  }));
  setCharges([own, { ...own, id: 'tran_200', order: 'ord_200' }]);
  await run();
  expect(read).toHaveBeenCalledTimes(201);
  expect(read).toHaveBeenNthCalledWith(1, 'ch_0');
  expect(read).toHaveBeenNthCalledWith(200, 'ch_199');
  expect(read).toHaveBeenNthCalledWith(201, 'ch_200');
  expect(await t.db.payment.findUnique({ where: { requestId: 'req_200' } })).toMatchObject({
    status: 'refunded',
    providerTransactionId: 'tran_200',
  });
  expect((await payment()).status).toBe('refunded');
  expect(await plan()).toBeNull();
  read.mockClear();
  vi.setSystemTime(Date.now() + 86_400_000);
  await run();
  expect(read.mock.calls).toEqual([['ch_0']]);
});

it('settles a fully refunded purchase even after a failed legacy checkout read', async () => {
  const { payment, read, plan, setCharges, cancel } = await purchase(direct);
  await run();
  const before = await payment();
  await t.db.payment.update({
    where: { id: before.id },
    data: {
      providerTransactionId: null,
      status: 'refunded',
      refundedAmountMinor: 2500,
      createdAt: new Date('2026-01-01'),
    },
  });
  setCharges(refunded.items);
  read.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({
    ...owned(direct),
    order: { ...direct.order, transaction: { id: direct.order.transaction } },
  });
  await run();
  expect(await plan()).toBe('studio_start');
  expect(cancel).not.toHaveBeenCalled();
  await run();
  expect((await payment()).providerTransactionId).toBe(direct.order.transaction);
  expect(await plan()).toBeNull();

  await run();
  expect(read).toHaveBeenCalledTimes(3);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it.each(['partialRefund', 'chargedBack', 'refunded'])(
  'reads only the listed %s checkout even behind 100 newer missing ids',
  async (status) => {
    const { read, setCharges, payment, plan } = await purchase(direct);
    await run();
    const { id } = await payment();
    await t.db.payment.update({
      where: { id },
      data: { providerTransactionId: null, createdAt: new Date('2026-01-01') },
    });
    await t.db.payment.createMany({
      data: Array.from({ length: 100 }, (_, i) => ({
        provider: 'fake',
        requestId: `req_${i}`,
        providerPaymentId: `ord_${i}`,
        providerCheckoutId: `ch_${i}`,
        createdAt: new Date('2026-02-01'),
        planKey: 'studio_start',
        currency: 'USD' as const,
        interval: 'month' as const,
        amountMinor: 2500,
        status: 'paid' as const,
      })),
    });
    read.mockClear();
    const refunded_amount = status === 'partialRefund' ? 100 : status === 'refunded' ? 2500 : 0;
    setCharges([{ ...own, status, refunded_amount }]);
    await run();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(direct.id);
    expect(await payment()).toMatchObject({
      providerTransactionId: direct.order.transaction,
      status:
        status === 'partialRefund' ? 'paid' : status === 'chargedBack' ? 'disputed' : 'refunded',
      refundedAmountMinor: refunded_amount || null,
    });
    expect(await plan()).toBe(status === 'refunded' ? null : 'studio_start');
  },
);

it('keeps the original transaction when a repeated checkout contradicts it', async () => {
  const { payment, alerts } = await purchase(start);
  await send('checkout.completed', {
    ...start,
    order: { ...start.order, transaction: { id: start.order.transaction } },
  });
  await send('checkout.completed', {
    ...start,
    order: { ...start.order, transaction: pro.last_transaction.id },
  });
  expect((await payment()).providerTransactionId).toBe(start.order.transaction);
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('kept the original') }),
  );
});

it('leaves a paid renewal in force until its own refund arrives', async () => {
  const { plan, setCharges, cancel, alerts, payment } = await purchase(direct);
  await run();
  const original = { ...own, order: undefined };
  const renewal = {
    ...own,
    order: 'ord_renewal',
    id: 'tran_renewal',
    status: 'paid',
    refunded_amount: 0,
  };
  setCharges([renewal, original]);
  await run();
  expect((await payment()).status).toBe('refunded');
  expect(await plan()).toBe('studio_start');
  expect(cancel).not.toHaveBeenCalled();
  const returned = { ...renewal, status: 'refunded', refunded_amount: 2500 };
  setCharges([returned, original]);
  await send('refund.created', { id: 'ref_renewal', transaction: returned });
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining('A charge other than the purchase was refunded'),
    }),
  );
  expect(await plan()).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it.each(['webhook', 'reconciliation'])(
  'settles two transaction-only halves with %s first',
  async (first) => {
    const { plan, payment, cancel, setCharges } = await purchase(direct);
    await run();
    const transaction = direct.order.transaction;
    const half = { refund_amount: 1250, refund_currency: 'USD' };
    const a = { ...half, id: 'ref_a', transaction };
    const b = { ...half, id: 'ref_b', transaction: { id: transaction } };
    setCharges(
      first === 'webhook' ? [{ ...own, status: 'partialRefund', refunded_amount: 1250 }] : [own],
    );
    if (first === 'reconciliation') {
      await run();
      expect(await payment()).toMatchObject({ status: 'refunded', refundedAmountMinor: 2500 });
      expect(await plan()).toBeNull();
      expect(cancel).toHaveBeenCalledTimes(1);
    }
    await send('refund.created', first === 'webhook' ? a : b);
    if (first === 'webhook') {
      expect(await payment()).toMatchObject({ status: 'paid', refundedAmountMinor: 1250 });
      expect(await plan()).toBe('studio_start');
    }
    setCharges([own]);
    await send('refund.created', first === 'webhook' ? b : a);
    expect(await payment()).toMatchObject({ status: 'refunded', refundedAmountMinor: 2500 });
    expect(await plan()).toBeNull();

    await run();
    expect(await plan()).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
  },
);

it('restores Free after the recorded couple refund', async () => {
  const f = await couple(t, 'captured@example.test');
  await t.db.payment.create({
    data: {
      weddingId: f.weddingId,
      userId: f.userId,
      requestId: once.request_id,
      provider: 'fake',
      providerProductId: once.product.id,
      providerCheckoutId: once.id,
      amountMinor: once.order.amount_paid,
      planKey: 'couple_full',
      currency: 'USD',
      interval: 'once',
    },
  });
  const metadata = { ...once.metadata, userId: f.userId, weddingId: f.weddingId };
  vi.spyOn(fake, 'getCheckout').mockResolvedValue({
    ...once,
    metadata,
    customer: { ...once.customer, metadata },
  });
  const immediate = vi.spyOn(fake, 'cancelImmediately');
  const list = vi.spyOn(fake, 'transactions').mockResolvedValue(paid.items);
  const plan = async () => (await t.app.get(Plans).forWedding(f.weddingId)).key;
  await run();
  expect(await plan()).toBe('couple_full');
  list.mockResolvedValue(refunded.items);
  await run();
  await run();
  expect(await plan()).toBe('couple_free');
  expect(immediate).not.toHaveBeenCalled();
});

it.each([true, false])(
  'adds the first half by transaction alone, expanded first = %s',
  async (expanded) => {
    const { payment, setCharges, plan } = await purchase(direct);
    await run();
    const id = direct.order.transaction;
    const half = { refund_amount: 1250, refund_currency: 'USD' };
    setCharges([{ ...own, status: 'partialRefund', refunded_amount: 1250 }]);
    await send('refund.created', { ...half, id: 'ref_first', transaction: expanded ? { id } : id });
    expect((await payment()).refundedAmountMinor).toBe(1250);
    setCharges([own]);
    await send('refund.created', { ...half, id: 'ref_last', transaction: expanded ? id : { id } });
    expect(await payment()).toMatchObject({ status: 'refunded', refundedAmountMinor: 2500 });
    expect(await plan()).toBeNull();
  },
);

it('uses the exact transaction before a conflicting checkout and order', async () => {
  const { payment, setCharges, plan } = await purchase(direct);
  await run();
  const other = await t.db.payment.create({
    data: {
      requestId: 'other',
      provider: 'fake',
      providerCheckoutId: 'other_checkout',
      providerPaymentId: 'other_order',
      providerTransactionId: 'other_transaction',
      planKey: 'couple_full',
      interval: 'once',
      currency: 'USD',
      amountMinor: 3900,
      paidAmountMinor: 3900,
      paidCurrency: 'USD',
      status: 'paid',
    },
  });
  setCharges([own]);
  await send('refund.created', {
    id: 'ref_exact',
    transaction: direct.order.transaction,
    refund_amount: 2500,
    refund_currency: 'USD',
    order: other.providerPaymentId,
    checkout: other.providerCheckoutId,
  });
  expect(await t.db.payment.findUnique({ where: { id: other.id } })).toEqual(other);
  expect((await payment()).status).toBe('refunded');
  expect(await plan()).toBeNull();
  setCharges([
    own,
    {
      id: 'other_transaction',
      order: 'other_order',
      amount_paid: 3900,
      refunded_amount: 1400,
      status: 'partialRefund',
    },
  ]);
  await send('refund.created', {
    id: 'ref_other',
    order: other.providerPaymentId,
    refund_amount: 1400,
    refund_currency: 'USD',
  });
  expect(await t.db.payment.findUnique({ where: { id: other.id } })).toMatchObject({
    status: 'paid',
    refundedAmountMinor: 1400,
  });
});

it('checks the purchase record for an order-only studio refund', async () => {
  const { payment, alerts, plan, setCharges } = await purchase(direct);
  await run();
  setCharges([{ ...own, status: 'paid', refunded_amount: null }]);
  const before = await payment();
  await send('refund.created', {
    id: 'ref_order',
    order: direct.order.id,
    refund_amount: 2500,
    refund_currency: 'USD',
  });
  expect(await payment()).toEqual(before);
  expect(await plan()).toBe('studio_start');
  expect(alerts).not.toHaveBeenCalled();
});

it('waits for the checkout transaction before applying a dispute', async () => {
  const { payment, alerts, setCharges, plan, cancel } = await purchase(direct);
  const transaction = { ...own, status: 'chargedBack', refunded_amount: 0 };
  await send('dispute.created', { id: 'disp_early', checkout: direct.id, transaction });
  expect((await payment()).status).toBe('pending');
  expect(alerts).not.toHaveBeenCalled();
  setCharges([transaction]);
  await run();
  expect((await payment()).status).toBe('disputed');
  expect(await plan()).toBe('studio_start');
  expect(cancel).not.toHaveBeenCalled();
});

it.each([
  ['update time', { updated_at: '2026-12-30T11:41:00Z' }],
  ['last charge', { last_transaction_id: 'tran_new', last_transaction: null }],
] as const)('waits when the %s changes during the customer search', async (_field, change) => {
  const { setCharges, get, payment, plan, alerts, cancel } = await purchase(direct);
  await run();
  setCharges([own]);
  get.mockResolvedValueOnce(owned(full)).mockResolvedValueOnce(owned({ ...full, ...change }));
  await send('refund.created', { transaction: own.id });
  expect((await payment()).status).toBe('refunded');
  expect(await plan()).toBe('studio_start');
  expect(alerts).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
  await run();
  expect(cancel).toHaveBeenCalledOnce();
  expect(await plan()).toBeNull();
});

it('checks an expired subscription again and requires a canceled answer', async () => {
  const { setSub, setCharges, row, alerts, cancel, get } = await purchase(direct);
  await run();
  const expired = owned({ ...full, status: 'expired' });
  setSub(expired);
  setCharges([own]);
  cancel.mockResolvedValueOnce(expired);
  await run();
  expect((await row()).status).toBe('expired');
  expect(cancel).toHaveBeenCalledOnce();
  expect(get).toHaveBeenCalledTimes(3);
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('cancel it by hand') }),
  );
  await run();
  expect(cancel).toHaveBeenCalledTimes(2);
  expect((await row()).status).toBe('canceled');
});

it.each(['refused', 'unclear'])(
  'confirms a concurrent cancellation after a %s reply',
  async (kind) => {
    const { setCharges, confirm, cancel, get, alerts, plan } = await purchase(direct);
    await run();
    setCharges([own]);
    cancel.mockImplementationOnce(async () => {
      await confirm();
      if (kind === 'refused') throw new Error('already canceled');
      return {};
    });
    await send('refund.created', { transaction: own.id });
    expect(get).toHaveBeenCalledTimes(3);
    expect(alerts).toHaveBeenCalledOnce();
    expect(await plan()).toBeNull();
  },
);

it('returns an upgrade under the purchase order and settles an already refunded duplicate', async () => {
  const { setSub, setCharges, plan, payment, cancel, alerts } = await purchase(start);
  await run();
  await t.db.payment.update({
    where: { id: (await payment()).id },
    data: { refundDue: 'duplicate' },
  });
  const original = downgrade.items.find((row) => row.id === start.order.transaction)!;
  const returned = { ...original, status: 'refunded', refunded_amount: original.amount_paid };
  setSub(pro);
  setCharges([returned, { ...pro.last_transaction, customer: start.customer.id }]);
  await run();
  const before = await payment();
  expect(before.status).toBe('refunded');
  expect(await plan()).toBe('studio_pro');
  setSub(downgraded);
  setCharges([returned, { ...downgraded.last_transaction, customer: start.customer.id }]);
  await send('refund.created', { transaction: downgraded.last_transaction, order: start.order.id });
  expect(await payment()).toEqual(before);
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('other than the purchase') }),
  );
  expect(cancel).toHaveBeenCalledOnce();
  expect(await plan()).toBeNull();
});

it('alerts on a different transaction even when only the subscription links a sparse checkout', async () => {
  const { payment, alerts, setCharges, read } = await purchase(direct);
  await send('checkout.completed', { ...direct, order: { ...direct.order, transaction: null } });
  setCharges([{ ...own, status: 'paid', refunded_amount: null }]);
  await send('dispute.created', {
    transaction: 'tran_renewal',
    subscription: direct.subscription.id,
  });
  expect(read).toHaveBeenCalledWith(direct.id);
  expect(await payment()).toMatchObject({ status: 'paid', providerTransactionId: own.id });
  expect(alerts).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      message: expect.stringContaining('A charge other than the purchase was disputed'),
    }),
  );
});

it('applies a canceled recheck without needing a last charge', async () => {
  const { get, setCharges, cancel, plan, alerts } = await purchase(direct);
  await run();
  setCharges([own]);
  get.mockResolvedValueOnce(owned(full)).mockResolvedValueOnce(
    owned({
      ...full,
      status: 'canceled',
      last_transaction_id: null,
      last_transaction: null,
    }),
  );
  await send('refund.created', { transaction: own.id });
  expect(await plan()).toBeNull();
  expect(cancel).not.toHaveBeenCalled();
  expect(alerts).toHaveBeenCalledOnce();
});

it('reports a failed checkout read once even when first seen in the charges stage', async () => {
  const { read, payment, alerts } = await purchase(direct);
  await send('checkout.completed', { ...direct, order: { ...direct.order, transaction: null } });
  read.mockRejectedValue(new Error('unavailable'));
  await run();
  expect(alerts).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: expect.stringContaining('Unknown charge') }),
  );
  await send('refund.created', { checkout: direct.id });
  await run();
  expect(alerts).toHaveBeenCalledOnce();
  expect((await payment()).providerTransactionId).toBeNull();
});

it('reports an unknown product once across cancellation and later subscription reads', async () => {
  const { setCharges, cancel, setSub, alerts, plan } = await purchase(direct);
  await run();
  setCharges([own]);
  const ended = owned({ ...full, status: 'canceled', product: 'prod_missing' });
  cancel.mockResolvedValueOnce(ended);
  await send('refund.created', { transaction: own.id });
  expect(await plan()).toBeNull();
  setSub(ended);
  await run();
  await run();
  expect(alerts.mock.calls.filter(([e]) => String(e).includes('unknown product'))).toHaveLength(1);
});

it('settles a renewal refund when the purchase was refunded during the lookup', async () => {
  const { setCharges, cancel, plan } = await purchase(direct);
  await run();
  const renewal = { ...own, id: 'tran_renewal', order: 'ord_renewal' };
  const effects = t.app.get(PaymentEffects);
  const check = effects.checkCharge.bind(effects);
  vi.spyOn(effects, 'checkCharge').mockImplementationOnce(async (found) => {
    setCharges([own, { ...renewal, status: 'paid', refunded_amount: null }]);
    await run();
    expect(cancel).not.toHaveBeenCalled();
    setCharges([own, renewal]);
    return check(found);
  });
  await send('refund.created', { transaction: renewal });
  expect(cancel).toHaveBeenCalledOnce();
  expect(await plan()).toBeNull();
});

it.each(['refunded', 'disputed'] as const)(
  'recovers a committed %s alert once after a crash before the lease',
  async (status) => {
    const { alerts, setCharges, payment, cancel } = await purchase(direct);
    await run();
    const refund = status === 'refunded';
    setCharges([
      refund ? own : { ...own, status: 'chargedBack' },
      { ...own, id: 'renewal', order: 'renewal_order', status: 'paid', refunded_amount: 0 },
    ]);
    const tell = vi.spyOn(t.app.get(BillingAlerts), 'tell').mockImplementationOnce(() => {
      throw new Error('stopped before claim');
    });
    await send(refund ? 'refund.created' : 'dispute.created', { transaction: own.id });
    const saved = await payment();
    const key = status + ':' + saved.id;
    expect(saved.status).toBe(status);
    expect(tell).toHaveBeenCalledWith(key, expect.any(String), expect.any(String));
    const where = { key: 'billing-refund:fake:' + key };
    expect(await t.db.notificationLog.findUnique({ where })).toBeNull();
    alerts.mockClear();
    vi.setSystemTime(saved.updatedAt.getTime() + 30 * 86_400_000);
    await run();
    await run();
    expect(await t.db.notificationLog.findUnique({ where })).toMatchObject({ status: 'sent' });
    expect(alerts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: `A subscription charge was ${status}: payment ${saved.id}`,
      }),
    );
    expect(cancel).not.toHaveBeenCalled();
  },
);

it('skips old, foreign, ownerless and held reversals, including a refund after a held dispute', async () => {
  const { alerts, payment, setCharges } = await purchase(direct);
  await run();
  const { id, studioId } = await payment();
  await t.db.payment.createMany({
    data: [
      { updatedAt: new Date(Date.now() - 30 * 86_400_000 - 1) },
      { provider: 'creem' },
      { studioId: null },
    ].map((extra, i) => ({
      requestId: 'skip_' + i,
      studioId,
      provider: 'fake',
      planKey: 'studio_start',
      currency: 'USD' as const,
      interval: 'month' as const,
      amountMinor: 2500,
      status: 'disputed' as const,
      ...extra,
    })),
  });
  await t.db.payment.update({
    where: { id },
    data: { status: 'disputed', refundDue: 'underpaid' },
  });
  setCharges([own]);
  await run();
  await run();
  expect((await payment()).status).toBe('refunded');
  expect(alerts.mock.calls.map(([e]) => String(e)).join()).not.toContain('A subscription charge');
});

it('keeps a dispute and a later full refund as separate subscription reports', async () => {
  const { alerts, setCharges, payment } = await purchase(direct);
  await run();
  setCharges([{ ...own, status: 'chargedBack' }]);
  await run();
  await run();
  setCharges([own]);
  await send('refund.created', { transaction: own.id });
  await run();
  const { id } = await payment();
  expect(alerts.mock.calls.map(([e]) => String(e))).toEqual([
    expect.stringContaining('disputed: payment ' + id),
    expect.stringContaining('refunded: payment ' + id),
  ]);
  const kinds = alerts.mock.calls.map(([error]) => reportInput(error, true).kind);
  expect(new Set(kinds).size).toBe(2);
});

it('reports a missing studio once for the linked purchase across daily reads', async () => {
  const { setSub, alerts, payment } = await purchase(direct);
  await t.db.payment.update({ where: { id: (await payment()).id }, data: { studioId: null } });
  setSub({ ...full, metadata: { requestId: direct.request_id } });
  await send('subscription.canceled', { ...full, metadata: { requestId: direct.request_id } });
  await run();
  await run();
  expect(alerts.mock.calls.filter(([e]) => String(e).includes('without a studio'))).toHaveLength(1);
});

it.each([null, own.order])('settles by transaction alone with listed order %j', async (order) => {
  const { read, payment, setCharges, plan, alerts } = await purchase(direct);
  const sparse = { ...direct, order: { ...direct.order, id: undefined } };
  await send('checkout.completed', sparse);
  read.mockResolvedValue(owned(sparse));
  setCharges([{ ...own, order }]);
  await run();
  expect(await payment()).toMatchObject({ status: 'refunded', providerPaymentId: null });
  expect(await plan()).toBeNull();
  expect(alerts.mock.calls.map(([e]) => String(e))).toEqual([
    expect.stringContaining('was refunded'),
  ]);
});

it.each(['conflict', 'sparse', 'pending', 'no checkout'])(
  'reports an unusable order once (%s)',
  async (reason) => {
    const { read, payment, setCharges, alerts } = await purchase(direct);
    const sparse = { ...direct, order: { ...direct.order, id: undefined } };
    await send('checkout.completed', reason === 'conflict' ? direct : sparse);
    const saved = await payment();
    if (reason === 'no checkout')
      await t.db.payment.update({ where: { id: saved.id }, data: { providerCheckoutId: null } });
    read.mockResolvedValue(
      reason === 'pending' ? { id: direct.id, status: 'pending' } : owned(sparse),
    );
    setCharges([{ ...own, order: 'ord_other' }]);
    for (let i = 0; i < 2; i++) {
      if (reason === 'conflict') await run();
      else await send('refund.created', { transaction: own.id });
    }
    expect((await payment()).status).toBe('paid');
    expect(alerts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining('Unknown charge of payment ' + saved.id),
      }),
    );
  },
);

it('reports retained money once when the refund time is missing after cancellation', async () => {
  const { setCharges, payment, alerts } = await purchase(direct);
  await run();
  setCharges([own]);
  await run();
  const { id } = await payment();
  await t.db.payment.update({ where: { id }, data: { refundedAt: null } });
  setCharges([own, { ...own, id: 'late', status: 'paid', refunded_amount: null }]);
  alerts.mockClear();
  await run();
  await run();
  expect(alerts).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: expect.stringContaining('unknown refund time') }),
  );
});

it('reports a shared order once when only the charge list ties it to the purchase', async () => {
  const { read, payment, setCharges, plan, alerts, cancel, row } = await purchase(direct);
  const sparse = { ...direct, order: { ...direct.order, id: undefined } };
  await send('checkout.completed', sparse);
  read.mockResolvedValue(owned(sparse));
  const { studioId, provider, providerCustomerId, planKey, interval, currency } = await row();
  await t.db.studioSubscription.create({
    data: {
      studioId,
      provider,
      providerCustomerId,
      planKey,
      interval,
      currency,
      providerSubscriptionId: 'other',
      status: 'canceled',
    },
  });
  setCharges([
    { ...own, id: 'upgrade', subscription: 'other', status: 'paid', refunded_amount: null },
    own,
  ]);
  await run();
  await run();
  expect(await payment()).toMatchObject({ status: 'refunded', providerPaymentId: null });
  expect(await plan()).toBe('studio_start');
  expect(cancel).not.toHaveBeenCalled();
  expect(alerts.mock.calls.map(([e]) => String(e))).toEqual([
    expect.stringContaining('was refunded'),
    expect.stringContaining('mismatched charge on shared order'),
  ]);
});

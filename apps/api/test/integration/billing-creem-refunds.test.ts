import { LIMITS } from '@wp/config/limits';
import { decideReport, initialReportState } from '@wp/core/report-gate';
import { expect, it, vi } from 'vitest';
import { PaymentEffects } from '../../src/modules/billing/effects.js';
import { PaymentWebhooks } from '../../src/modules/billing/payment-webhooks.js';
import { CreemPayments } from '../../src/providers/payments/creem.js';
import { reportInput } from '../../src/providers/report-kind.js';
import start from '../fixtures/creem/checkout-subscription-completed.json' with { type: 'json' };
import direct from '../fixtures/creem/checkout-subscription-start-refund-case.json' with { type: 'json' };
import canceled from '../fixtures/creem/subscription-canceled.json' with { type: 'json' };
import pro from '../fixtures/creem/subscription-changed-pro.json' with { type: 'json' };
import downgraded from '../fixtures/creem/subscription-downgraded-start.json' with { type: 'json' };
import full from '../fixtures/creem/subscription-full-refund.json' with { type: 'json' };
import downgrade from '../fixtures/creem/transactions-search-downgrade.json' with { type: 'json' };
import { fake, own, owned, purchase, run, send, t } from './billing-creem-fixtures.js';
import { ok } from './fixtures.js';
import { studio } from './studio-fixtures.js';

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const refund = () => send('refund.created', { id: 'ref_direct', transaction: own });
async function bought() {
  const api = await purchase(direct);
  await run();
  api.setSub(full);
  api.setCharges([own]);
  return api;
}

const answerFields = {
  id: 'sub_other',
  customer: { id: 'cust_other' },
  mode: 'live',
  status: 'suspended',
  updated_at: '2026-12-30T11:59:00Z',
  last_transaction_id: 'tran_other',
  last_transaction: { id: 'tran_other' },
};
const mutations = Object.entries(answerFields).flatMap(([field, other]) =>
  Object.entries({ missing: undefined, null: null, blank: ' \t', invalid: 42, other }).map(
    ([fault, value]) => ({ field, fault, value }),
  ),
);
for (const phase of ['before', 'after']) {
  it.each(mutations)(
    `checks $field ($fault) ${phase} cancellation`,
    async ({ field, fault, value }) => {
      const { get, cancel, plan, row, alerts } = await bought();
      const before = phase === 'before';
      const answer = before ? full : canceled;
      const reply = before ? get : cancel;
      reply.mockResolvedValueOnce(owned({ ...answer, [field]: value }));
      await refund();
      // Either last id alone is valid. A real recent timestamp delays the initial read only.
      const redundant = field.startsWith('last_transaction') && value == null;
      const recent = field === 'updated_at' && fault === 'other';
      const confirmed = redundant || (recent && !before);
      expect(cancel).toHaveBeenCalledTimes(before && !confirmed ? 0 : 1);
      expect((await row()).status).toBe(confirmed ? 'canceled' : 'active');
      expect(await plan()).toBe(confirmed ? null : 'studio_start');
      if (!confirmed && !recent) {
        expect(alerts).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining(before ? 'Refunded payment' : 'cancel it by hand'),
          }),
        );
      }
    },
  );
}
it.each(mutations.filter(({ field }) => field.startsWith('last_transaction')))(
  'rejects a broken sole $field ($fault) before cancellation',
  async ({ field, value }) => {
    const { get, cancel, plan, setCharges } = await bought();
    // Exercise both a missing charge and a real id belonging to another subscription.
    if (field === 'last_transaction_id')
      setCharges([own, { ...own, id: 'tran_other', subscription: 'sub_other' }]);
    get.mockResolvedValueOnce(
      owned({
        ...full,
        last_transaction: null,
        last_transaction_id: null,
        [field]: value,
      }),
    );
    await refund();
    expect(cancel).not.toHaveBeenCalled();
    expect(await plan()).toBe('studio_start');
  },
);

it('ends at the provider first and allows immediate repurchase with no running plan', async () => {
  const { cancel, confirm, plan, billing, again, get, page, payment } = await bought();
  let during;
  cancel.mockImplementationOnce(async () => {
    during = [(await payment()).status, await plan()];
    return confirm();
  });
  await refund();
  expect(during).toEqual(['refunded', 'studio_start']);
  expect(get).toHaveBeenCalledWith(full.id);
  expect(page).toHaveBeenCalledExactlyOnceWith(full.customer.id, 1);
  expect(cancel).toHaveBeenCalledExactlyOnceWith(full.id);
  expect(await billing()).toMatchObject({
    subscription: { status: 'canceled', active: false },
    subscriptions: [],
  });
  expect(await plan()).toBeNull();
  const next = await ok(again(), 201);
  const event = await fake.completeCheckout(next.url.split('/').pop()!);
  await t.app.get(PaymentWebhooks).process(event.rawBody, event.headers);
  expect(await plan()).toBe('studio_start');
});

it.each([
  ['4xx', 409],
  ['5xx', 503],
  ['timeout', null],
  ['wrong id', { id: 'sub_other' }],
  ['wrong customer', { customer: 'cust_other' }],
  ['wrong mode', { mode: 'live' }],
  ['other status', { status: 'scheduled_cancel' }],
  ['missing update time', { updated_at: undefined }],
] as const)(
  'keeps the plan for %s, alerts once over three runs and retries successfully',
  async (_name, answer) => {
    const { cancel, confirm, plan, row, alerts, subs } = await bought();
    const client = new CreemPayments(
      { apiKey: 'test', webhookSecret: 'test', apiBase: 'https://example.test' },
      async () => {
        if (answer === null) throw new DOMException('Timed out', 'TimeoutError');
        return typeof answer === 'number'
          ? new Response(null, { status: answer })
          : Response.json(owned({ ...canceled, ...answer }));
      },
    );
    cancel.mockImplementation((id) => client.cancelImmediately(id));
    await refund();
    expect(await plan()).toBe('studio_start');
    subs.mockResolvedValue([]);
    for (let i = 0; i < 3; i++) {
      await run();
      expect(await plan()).toBe('studio_start');
      expect(await row()).toMatchObject({ status: 'active', paymentHeld: false });
    }
    expect(cancel).toHaveBeenCalledTimes(4);
    expect(
      alerts.mock.calls.filter(([error]) => String(error).includes('cancel it by hand')),
    ).toHaveLength(1);
    cancel.mockImplementation(confirm);
    await run();
    expect(cancel).toHaveBeenCalledTimes(5);
    expect(await plan()).toBeNull();
  },
);

it('applies a canceled subscription without asking for cancellation', async () => {
  const { setSub, plan, row, page, cancel } = await bought();
  setSub({ ...canceled, updated_at: new Date().toISOString() });
  await refund();
  expect(await plan()).toBeNull();
  expect((await row()).status).toBe('canceled');
  expect(page).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

it.each([
  ['wrong id', { id: 'sub_other' }],
  ['wrong customer', { customer: 'cust_other' }],
  ['missing customer', { customer: null }],
  ['wrong mode', { mode: 'prod' }],
  ['missing mode', { mode: undefined }],
  ['unknown status', { status: 'new' }],
  ['missing updated_at', { updated_at: undefined }],
  ['invalid updated_at', { updated_at: '2026-02-30T00:00:00Z' }],
] as const)('reports an unknown subscription once for %s', async (_name, change) => {
  const { get, plan, cancel, page, alerts } = await bought();
  get.mockResolvedValue(owned({ ...full, ...change }));
  await refund();
  await run();
  await run();
  expect(await plan()).toBe('studio_start');
  expect(cancel).not.toHaveBeenCalled();
  expect(page).not.toHaveBeenCalled();
  expect(alerts.mock.calls.filter(([error]) => String(error).includes('unknown'))).toHaveLength(1);
});

it.each(['subscription', 'charges'])(
  'recovers after a failed read of %s without a global search hit',
  async (source) => {
    const { get, page, plan, cancel, alerts, charges, subs } = await bought();
    subs.mockResolvedValue([]);
    charges.mockResolvedValue([]);
    const read = source === 'subscription' ? get : page;
    read.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    await refund();
    await run();
    expect(await plan()).toBe('studio_start');
    expect(cancel).not.toHaveBeenCalled();
    expect(alerts.mock.calls.filter(([error]) => String(error).includes('unknown'))).toHaveLength(
      1,
    );
    await run();
    expect(await plan()).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  },
);

it('waits silently at 9:59 and settles at 10:00 by the provider clock', async () => {
  const { setSub, plan, page, cancel, alerts } = await bought();
  const now = Date.now();
  setSub({ ...full, updated_at: new Date(now - 599_000).toISOString() });
  await refund();
  expect(alerts).toHaveBeenCalledOnce();
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining('A subscription charge was refunded'),
    }),
  );
  alerts.mockClear();
  vi.setSystemTime(now + 999);
  await run();
  expect(page).not.toHaveBeenCalled();
  expect(alerts).not.toHaveBeenCalled();
  expect(await plan()).toBe('studio_start');
  vi.setSystemTime(now + 1000);
  await run();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(await plan()).toBeNull();
});

it.each([
  ['Start → Pro → Start', null, downgraded],
  ['Start → Pro', 'studio_pro', pro],
] as const)('%s followed by a refunded purchase leaves %s', async (_story, expected, sub) => {
  const { setSub, setCharges, plan, payment, cancel, alerts } = await purchase(start);
  await run();
  setSub(pro);
  await run();
  expect(await plan()).toBe('studio_pro');
  setSub(sub);
  const original = downgrade.items.find((row) => row.id === start.order.transaction)!;
  const returned = { ...original, status: 'refunded', refunded_amount: original.amount_paid };
  const upgrade = { ...sub.last_transaction, customer: start.customer.id };
  setCharges([returned, upgrade]);
  await run();
  expect((await payment()).status).toBe('refunded');
  expect(await plan()).toBe(expected);
  expect(cancel).toHaveBeenCalledTimes(expected ? 0 : 1);
  expect(alerts).toHaveBeenCalledTimes(1);
});

it('keeps Pro when only the stored checkout order ties a misattributed upgrade to the purchase', async () => {
  const { setSub, setCharges, plan, cancel, alerts } = await purchase(start);
  await run();
  setSub({ ...pro, last_transaction_id: start.order.transaction, last_transaction: null });
  const original = downgrade.items.find((row) => row.id === start.order.transaction)!;
  setCharges([
    { ...original, order: null, status: 'refunded', refunded_amount: original.amount_paid },
    { ...pro.last_transaction, customer: start.customer.id, subscription: 'sub_other' },
  ]);
  await run();
  expect(await plan()).toBe('studio_pro');
  expect(cancel).not.toHaveBeenCalled();
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining('mismatched charge on shared order'),
    }),
  );
});

it.each([
  ['another subscription', { subscription: 'sub_other' }],
  ['a one-time payment', { subscription: null, type: 'payment' }],
] as const)('keeps Pro when its last charge is attributed to %s', async (_name, change) => {
  const { setSub, setCharges, plan, cancel, alerts, payment } = await purchase(start);
  await run();
  setSub(pro);
  const original = downgrade.items.find((row) => row.id === start.order.transaction)!;
  setCharges([
    { ...original, status: 'refunded', refunded_amount: original.amount_paid },
    { ...pro.last_transaction, customer: start.customer.id, ...change },
  ]);
  await run();
  expect((await payment()).status).toBe('refunded');
  expect(await plan()).toBe('studio_pro');
  expect(cancel).not.toHaveBeenCalled();
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('mismatched') }),
  );
});

it.each([
  ['last_transaction_id', pro],
  ['expanded transaction only', { ...pro, last_transaction_id: undefined }],
  ['no transaction id', { ...pro, last_transaction_id: undefined, last_transaction: null }],
] as const)('keeps Pro when the charge list omits the upgrade (%s)', async (_name, sub) => {
  const { setSub, setCharges, plan, payment, cancel, alerts, page } = await purchase(start);
  await run();
  setSub(sub);
  await run();
  expect(await plan()).toBe('studio_pro');
  const original = downgrade.items.find((row) => row.id === start.order.transaction)!;
  const returned = { ...original, status: 'refunded', refunded_amount: original.amount_paid };
  setCharges([returned]);
  for (let i = 0; i < 2; i++) {
    await run();
    expect((await payment()).status).toBe('refunded');
    expect(await plan()).toBe('studio_pro');
    expect(cancel).not.toHaveBeenCalled();
  }
  expect(page).toHaveBeenCalledTimes(2);
  expect(alerts).toHaveBeenCalledTimes(2);
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining('A subscription charge was refunded'),
    }),
  );
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('last transaction') }),
  );
  setSub(pro);
  setCharges([returned, { ...pro.last_transaction, customer: start.customer.id }]);
  await run();
  expect(page).toHaveBeenCalledTimes(3);
  expect(await plan()).toBe('studio_pro');
  expect(cancel).not.toHaveBeenCalled();
  expect(alerts).toHaveBeenCalledTimes(2);
});

it('requires consistent last transaction ids but ignores stale snapshot amounts and status', async () => {
  const { setSub, setCharges, plan, cancel, alerts } = await bought();
  const other = { ...own, id: 'tran_other' };
  setCharges([own, other]);
  setSub({ ...full, last_transaction_id: other.id });
  await run();
  expect(await plan()).toBe('studio_start');
  expect(cancel).not.toHaveBeenCalled();
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('last transaction') }),
  );
  setSub({
    ...full,
    last_transaction_id: null,
    last_transaction: { ...own, status: 'paid', refunded_amount: null },
  });
  await run();
  expect(cancel).toHaveBeenCalledOnce();
  expect(await plan()).toBeNull();
});

it.each(['subscription', 'customer'])(
  'treats a purchase on another %s as unknown',
  async (field) => {
    const { page, plan, cancel, alerts } = await bought();
    page.mockResolvedValue({
      items: [{ ...own, [field]: 'other' }],
      pagination: {
        total_pages: 1,
        prev_page: null,
        total_records: 1,
        current_page: 1,
        next_page: null,
      },
    });
    await refund();
    await run();
    expect(await plan()).toBe('studio_start');
    expect(cancel).not.toHaveBeenCalled();
    expect(
      alerts.mock.calls.filter(([error]) => String(error).includes('mismatched')),
    ).toHaveLength(1);
  },
);

it('ignores an active search started during cancellation and applied after confirmation', async () => {
  const { cancel, confirm, subs, row, plan, get } = await bought();
  const posted = signal();
  const searched = signal();
  const release = signal();
  cancel.mockImplementationOnce(async () => {
    posted.resolve();
    await searched.promise;
    vi.setSystemTime(Date.now() + 1000);
    return confirm();
  });
  subs.mockImplementationOnce(async () => {
    searched.resolve();
    await release.promise;
    return [owned(full)];
  });
  const hook = refund();
  await posted.promise;
  vi.setSystemTime(Date.now() + 1000);
  const scan = run();
  await hook;
  const confirmed = new Date();
  release.resolve();
  await scan;
  expect(await row()).toMatchObject({ status: 'canceled', lastProviderEventAt: confirmed });
  expect(get).toHaveBeenCalledTimes(2);
  expect(await plan()).toBeNull();
});

it('settles safely when the webhook and daily run cancel together', async () => {
  const { cancel, confirm, plan, alerts, payment } = await bought();
  const both = signal();
  cancel.mockImplementation(async () => {
    if (cancel.mock.calls.length === 2) both.resolve();
    await both.promise;
    return confirm();
  });
  const hook = refund();
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  await Promise.all([hook, run()]);
  expect((await payment()).status).toBe('refunded');
  expect(await plan()).toBeNull();
  expect(alerts).toHaveBeenCalledTimes(1);
});

it.each(['webhook', 'crash'])(
  'reports a concurrent charge once on a later daily run after %s',
  async (source) => {
    const { cancel, setSub, setCharges, plan, alerts, page, payment, subs } = await bought();
    const during = {
      ...own,
      id: 'tran_during',
      order: 'ord_new',
      status: 'paid',
      refunded_amount: null,
      created_at: Date.now() + 1,
    };
    cancel.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 2);
      const ended = { ...canceled, last_transaction_id: during.id, last_transaction: during };
      setSub(ended);
      if (source === 'crash') throw new Error('response lost');
      return ended;
    });
    if (source === 'webhook') await refund();
    else await run();
    expect(await plan()).toBeNull();
    expect(alerts).toHaveBeenCalledOnce();
    expect((await payment()).refundedAt!.getTime()).toBeLessThan(during.created_at);
    expect(page).toHaveBeenCalledTimes(1);
    alerts.mockClear();
    await run();
    expect(await plan()).toBeNull();
    expect(alerts).not.toHaveBeenCalled();
    setCharges([own, during, { ...during, id: 'tran_before', created_at: during.created_at - 1 }]);
    subs.mockResolvedValue([]);
    for (let day = 1; day <= 3; day++) {
      vi.setSystemTime(Date.now() + 86_400_000);
      await run();
    }
    expect(alerts).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringContaining('tran_during was taken: give it back'),
      }),
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    page.mockClear();
    const until = Date.parse(canceled.current_period_end_date) + 30 * 86_400_000;
    vi.setSystemTime(until);
    await run();
    expect(page).toHaveBeenCalledOnce();
    page.mockClear();
    vi.setSystemTime(until + 1);
    await run();
    expect(page).not.toHaveBeenCalled();
  },
);

it('checks a recent refund through day 30 without a new end timestamp', async () => {
  const { setSub, setCharges, cancel, row, payment, alerts, page, subs } = await bought();
  const day = 86_400_000;
  const scheduled = new Date(Date.now() - 9 * day);
  const before = await row();
  await t.db.studioSubscription.update({
    where: { id: before.id },
    data: {
      status: 'scheduled_cancel',
      canceledAt: scheduled,
      currentPeriodEnd: null,
    },
  });
  const answer = { ...full, current_period_end_date: null, canceled_at: null };
  setSub({ ...answer, status: 'scheduled_cancel' });
  cancel.mockResolvedValueOnce(owned({ ...answer, status: 'canceled' }));
  await refund();
  expect(await row()).toMatchObject({
    status: 'canceled',
    canceledAt: scheduled,
    currentPeriodEnd: null,
  });
  const at = (await payment()).refundedAt!.getTime();
  subs.mockResolvedValue([]);
  setCharges([
    own,
    { ...own, id: 'tran_late', status: 'paid', refunded_amount: null, created_at: at + 1 },
  ]);
  alerts.mockClear();
  page.mockClear();
  for (const days of [1, 30, 31]) {
    vi.setSystemTime(at + days * day);
    await run();
    expect(page).toHaveBeenCalledTimes(days === 1 ? 1 : 2);
  }
  expect(alerts).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      message: expect.stringContaining('tran_late was taken: give it back'),
    }),
  );
});

it('reports an unreadable recent list once and checks it again', async () => {
  const { page, alerts } = await bought();
  await refund();
  alerts.mockClear();
  page.mockResolvedValue({});
  await run();
  await run();
  expect(page).toHaveBeenCalledTimes(3);
  expect(alerts).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: expect.stringContaining('unknown') }),
  );
});

it('reports each late charge even if another charge is unreadable', async () => {
  const { setCharges, alerts } = await bought();
  await refund();
  alerts.mockClear();
  const paid = { ...own, status: 'paid', refunded_amount: null, created_at: Date.now() + 1 };
  setCharges([
    own,
    { ...paid, id: 'missing_time', created_at: null },
    { ...paid, id: 'missing_status', status: null },
    { ...paid, id: 'first_late' },
    { ...paid, id: 'second_late', status: 'partialRefund', refunded_amount: 1 },
  ]);
  await run();
  await run();
  expect(alerts).toHaveBeenCalledTimes(3);
  for (const message of ['unknown', 'first_late', 'second_late']) {
    expect(alerts).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining(message) }),
    );
  }
});

it('excludes paid rows only after confirming the other studio and couple order locally', async () => {
  const { setCharges, plan, cancel, alerts, read } = await bought();
  const other = await studio(t, null);
  const sub = await t.db.studioSubscription.create({
    data: {
      provider: 'fake',
      providerSubscriptionId: 'sub_other',
      providerCustomerId: 'other_customer',
      studioId: other.studioId,
      planKey: 'studio_start',
      interval: 'month',
      currency: 'USD',
      status: 'active',
    },
  });
  const once = await t.db.payment.create({
    data: {
      provider: 'creem',
      requestId: 'req_once',
      providerPaymentId: 'ord_once',
      interval: 'once',
      currency: 'USD',
      amountMinor: 3900,
      status: 'paid',
      planKey: 'couple_full',
    },
  });
  const paid = { ...own, status: 'paid', refunded_amount: null };
  const renewal = {
    ...paid,
    id: 'tran_renewal',
    order: 'ord_other',
    subscription: sub.providerSubscriptionId,
  };
  const couple = {
    ...paid,
    id: 'tran_once',
    order: { id: 'ord_once' },
    type: 'payment',
    subscription: null,
  };
  setCharges([own, renewal]);
  await refund();
  expect(await plan()).toBe('studio_start');
  const where = { id: sub.id };
  await t.db.studioSubscription.update({
    where,
    data: { providerCustomerId: own.customer, provider: 'creem' },
  });
  await run();
  expect(cancel).not.toHaveBeenCalled();
  await t.db.studioSubscription.update({ where, data: { provider: 'fake' } });
  setCharges([own, renewal, couple]);
  await run();
  expect(cancel).not.toHaveBeenCalled();
  await t.db.payment.update({
    where: { id: once.id },
    data: { provider: 'fake', interval: 'month' },
  });
  await run();
  expect(cancel).not.toHaveBeenCalled();
  const payment = { id: once.id };
  await t.db.payment.update({ where: payment, data: { interval: 'once' } });
  await run();
  expect(cancel).not.toHaveBeenCalled();
  await t.db.payment.update({ where: payment, data: { providerTransactionId: 'tran_different' } });
  await run();
  expect(cancel).not.toHaveBeenCalled();
  await t.db.payment.update({
    where: payment,
    data: { providerCheckoutId: 'ch_once', providerTransactionId: null, createdAt: new Date() },
  });
  read.mockResolvedValueOnce({
    id: 'ch_once',
    status: 'completed',
    order: { id: 'ord_once', transaction: couple.id },
  });
  await run();
  expect(read).toHaveBeenLastCalledWith('ch_once');
  expect(await t.db.payment.findUniqueOrThrow({ where: payment })).toMatchObject({
    providerTransactionId: couple.id,
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(await plan()).toBeNull();
  expect(alerts.mock.calls.filter(([e]) => String(e).includes('Refunded payment'))).toHaveLength(1);
});

it('gives unknown data, manual cancellation and late charges separate report kinds', async () => {
  const { setCharges, cancel, alerts, page } = await bought();
  page.mockResolvedValueOnce({
    items: [{ ...own, id: 'tran_other' }],
    pagination: {
      total_pages: 1,
      prev_page: null,
      current_page: 1,
      next_page: null,
      total_records: 1,
    },
  });
  await refund();
  setCharges([own]);
  cancel.mockRejectedValueOnce(new Error('offline'));
  await run();
  await run();
  const late = { ...own, status: 'paid', refunded_amount: null, created_at: Date.now() + 1 };
  setCharges([own, { ...late, id: 'late1' }, { ...late, id: 'late2' }]);
  await run();
  await run();
  const inputs = alerts.mock.calls.slice(1).map(([error]) => reportInput(error, true));
  expect(inputs.map((input) => input.alertText)).toEqual([
    expect.stringContaining('missing purchase'),
    expect.stringContaining('cancel it by hand'),
    expect.stringContaining('late1'),
    expect.stringContaining('late2'),
  ]);
  let state = initialReportState();
  expect(
    inputs.map((input) => {
      const decision = decideReport(state, input, Date.now(), LIMITS.serverReports);
      state = decision.state;
      return decision.send;
    }),
  ).toEqual([true, true, true, false]);
  expect(
    await t.db.notificationLog.count({ where: { kind: 'billing_refund', status: 'sent' } }),
  ).toBe(5);
});

it('retries a failed alert without marking its lease sent', async () => {
  const { page, alerts, payment } = await bought();
  page.mockResolvedValue({});
  alerts
    .mockImplementationOnce(() => undefined)
    .mockImplementationOnce(() => {
      throw new Error('capture failed');
    });
  await refund();
  const key = 'billing-refund:fake:unknown:' + (await payment()).id;
  const lease = () => t.db.notificationLog.findUniqueOrThrow({ where: { key } });
  expect(await lease()).toMatchObject({ status: 'pending', attempts: 1 });
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining('Could not check refunded payment'),
    }),
  );
  await run();
  expect(await lease()).toMatchObject({ status: 'sent', attempts: 2 });
});

it('reports a failed webhook write after commit and retries from the confirmed end', async () => {
  const { alerts, cancel, payment, plan, subs } = await bought();
  vi.spyOn(t.app.get(PaymentEffects), 'subscriptionChanged').mockRejectedValueOnce(
    new Error('write failed'),
  );
  await refund();
  expect((await payment()).status).toBe('refunded');
  expect(await plan()).toBe('studio_start');
  expect(alerts).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringContaining('Could not check refunded payment'),
    }),
  );
  subs.mockResolvedValue([]);
  await run();
  expect(await plan()).toBeNull();
  expect(cancel).toHaveBeenCalledOnce();
});

it.each(['already ended', 'newly canceled'])(
  'finishes other daily candidates after a write fails (%s)',
  async (phase) => {
    const { subs, get, cancel, setCharges, setSub, row } = await bought();
    setSub({ ...full, updated_at: new Date().toISOString() });
    await refund();
    subs.mockResolvedValue([]);
    const s = await studio(t, null);
    const second = 'sub_second';
    await t.db.payment.create({
      data: {
        studioId: s.studioId,
        requestId: 'req_second',
        provider: 'fake',
        providerTransactionId: 'tran_second',
        planKey: 'studio_start',
        interval: 'month',
        currency: 'USD',
        amountMinor: 2500,
        status: 'refunded',
        refundedAt: new Date(),
      },
    });
    await t.db.studioSubscription.create({
      data: {
        studioId: s.studioId,
        purchaseRequestId: 'req_second',
        provider: 'fake',
        providerSubscriptionId: second,
        providerCustomerId: own.customer,
        planKey: 'studio_start',
        interval: 'month',
        currency: 'USD',
        status: 'active',
      },
    });
    const answer = (id: string, status: string) => ({
      ...owned(full),
      id,
      status,
      last_transaction_id: id === second ? 'tran_second' : own.id,
      last_transaction: null,
      metadata: {},
    });
    setCharges([own, { ...own, id: 'tran_second', order: 'ord_second', subscription: second }]);
    get
      .mockClear()
      .mockImplementation(async (id) =>
        answer(id, phase === 'already ended' ? 'canceled' : 'active'),
      );
    cancel.mockImplementation(async (id) => answer(id, 'canceled'));
    const apply = vi
      .spyOn(t.app.get(PaymentEffects), 'subscriptionChanged')
      .mockRejectedValueOnce(new Error('write failed'));
    await expect(run()).rejects.toThrow('Reconciliation stages failed: refunds');
    expect(get).toHaveBeenCalledTimes(phase === 'already ended' ? 2 : 4);
    expect(apply).toHaveBeenCalledTimes(2);
    const ids = [(await row()).providerSubscriptionId, second];
    expect(
      await t.db.studioSubscription.count({
        where: { providerSubscriptionId: { in: ids }, status: 'canceled' },
      }),
    ).toBe(1);
    await run();
    expect(
      await t.db.studioSubscription.count({
        where: { providerSubscriptionId: { in: ids }, status: 'canceled' },
      }),
    ).toBe(2);
  },
);

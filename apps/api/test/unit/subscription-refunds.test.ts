import { describe, expect, it, vi } from 'vitest';
import { judge } from '../../src/modules/billing/subscription-refunds.js';
import { readCharges } from '../../src/providers/payments/charges.js';
import { CreemPayments } from '../../src/providers/payments/creem.js';
import canceled from '../fixtures/creem/subscription-canceled.json' with { type: 'json' };
import active from '../fixtures/creem/subscription-full-refund.json' with { type: 'json' };
import first from '../fixtures/creem/transactions-search-page-1.json' with { type: 'json' };
import second from '../fixtures/creem/transactions-search-page-2.json' with { type: 'json' };
import third from '../fixtures/creem/transactions-search-page-3.json' with { type: 'json' };
import fourth from '../fixtures/creem/transactions-search-page-4.json' with { type: 'json' };

type Raw = Record<string, unknown>;
const purchase = first.items[1]!;
const { customer, subscription, id } = purchase;
const extra = { ...purchase, id: 'tran_later' };
const decision = (...rows: Raw[]) =>
  judge(rows, customer, subscription, id, { last_transaction_id: id });
const client = (fetcher: typeof fetch) =>
  new CreemPayments(
    { apiBase: 'https://example.test', apiKey: 'test', webhookSecret: 'test' },
    fetcher,
  );

describe('judge', () => {
  it.each([
    ['id', 1],
    ['customer', {}],
    ['status', false],
    ['amount_paid', '2500'],
    ['refunded_amount', '2500'],
  ] as const)('checks missing, null, invalid and valid %s', (field, invalid) => {
    const row: Raw = { ...extra };
    delete row[field];
    for (const value of [row, { ...row, [field]: null }, { ...row, [field]: invalid }]) {
      expect(decision(purchase, value)).toMatchObject({
        kind: 'unknown',
        reason: expect.any(String),
      });
    }
    expect(decision(purchase, extra).kind).toBe('returned');
  });

  it.each(['type', 'created_at'])('does not need %s to judge a linked charge', (field) => {
    const row: Raw = { ...extra };
    delete row[field];
    for (const value of [row, { ...row, [field]: null }, { ...row, [field]: {} }, extra]) {
      expect(decision(purchase, value).kind).toBe('returned');
    }
  });
  it.each(['id', 'subscription', 'customer', 'status'])('rejects blank %s', (field) => {
    expect(decision(purchase, { ...extra, [field]: '  ' }).kind).toBe('unknown');
  });
  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])(
    'rejects invalid amounts %s',
    (value) => {
      for (const field of ['amount_paid', 'refunded_amount']) {
        expect(decision(purchase, { ...extra, [field]: value }).kind).toBe('unknown');
      }
    },
  );
  it.each(['declined', 'canceled', 'void', 'uncollectible'])(
    'allows %s only for an unpaid extra charge',
    (status) => {
      for (const amount_paid of [0, null]) {
        const unpaid = { ...purchase, status, amount_paid, refunded_amount: null };
        expect(decision(unpaid).kind).toBe('unknown');
        expect(decision(purchase, { ...unpaid, id: extra.id }).kind).toBe('returned');
      }
      expect(decision(purchase, { ...extra, status, refunded_amount: 0 }).kind).toBe(
        'money remains',
      );
    },
  );
  it.each(['failed', 'pending', 'chargeback', 'chargedBack', 'new', 'paid', 'partialRefund'])(
    'distinguishes retained money from an unresolved %s charge',
    (status) => {
      for (const amount_paid of [0, null]) {
        expect(decision(purchase, { ...extra, status, amount_paid, refunded_amount: 0 }).kind).toBe(
          'unknown',
        );
      }
      expect(decision(purchase, { ...extra, status, refunded_amount: 1 }).kind).toBe(
        'money remains',
      );
      expect(decision(purchase, { ...extra, status }).kind).toBe('unknown');
    },
  );
  it('keeps paid money with a null refund and requires a positive fully returned purchase', () => {
    expect(decision({ ...purchase, status: 'paid', refunded_amount: null }).kind).toBe(
      'money remains',
    );
    expect(decision({ ...purchase, amount_paid: 0 }).kind).toBe('unknown');
    expect(decision({ ...purchase, refunded_amount: 2400 }).kind).toBe('money remains');
    expect(decision({ ...purchase, refunded_amount: 2600 }).kind).toBe('returned');
    expect(decision(extra).kind).toBe('unknown');
    expect(
      decision({ ...purchase, customer: { id: customer }, subscription: { id: subscription } })
        .kind,
    ).toBe('returned');
  });
  it.each([
    { subscription: 'other' },
    { customer: 'other' },
    { subscription: null, type: 'payment' },
  ])('rejects a purchase attributed elsewhere %j', (change) => {
    expect(decision({ ...purchase, ...change }, extra).kind).toBe('unknown');
  });
  it('only ignores another paid charge with a subscription or one-time order we know', () => {
    const known = { subscriptions: new Set(['other']), once: new Map([[extra.id, 'ord_once']]) };
    const check = (row: Raw, last = id) =>
      judge(
        [purchase, row],
        customer,
        subscription,
        id,
        { last_transaction_id: last },
        purchase.order,
        known,
      ).kind;
    const paid = { ...extra, status: 'paid', refunded_amount: null, order: 'ord_once' };
    const other = { ...paid, subscription: { id: 'other' } };
    expect(check(other)).toBe('returned');
    expect(check({ ...other, subscription: 'unknown' })).toBe('unknown');
    expect(check({ ...other, order: purchase.order })).toBe('unknown');
    expect(check(other, other.id)).toBe('unknown');
    for (const sub of [undefined, null]) {
      const once = { ...paid, type: 'payment', subscription: sub };
      expect(check(once)).toBe('returned');
      expect(check({ ...once, id: 'tran_else' })).toBe('unknown');
      expect(
        check({ ...once, id: 'tran_else', status: 'refunded', refunded_amount: once.amount_paid }),
      ).toBe('returned');
      known.once.clear();
      expect(check(once)).toBe('unknown');
      known.once.set(once.id, 'ord_once');
      expect(check(once, once.id)).toBe('unknown');
      for (const type of [undefined, null, 3, 'invoice']) {
        expect(check({ ...once, type })).toBe('unknown');
      }
      for (const order of [undefined, null, ' ', 'ord_unknown']) {
        expect(check({ ...once, order })).toBe('unknown');
      }
    }
    expect(check({ ...paid, type: 'payment', subscription: { id: 123 } })).toBe('unknown');
  });

  it('checks all 48 combinations of stored order, subscription, shared order and balance', () => {
    expect.assertions(48);
    const renewal = { ...purchase, id: 'tran_renewal', order: { id: 'ord_renewal' } };
    const known = { subscriptions: new Set(['other']), once: new Map<string, string>() };
    const current = { last_transaction_id: renewal.id };
    // Expected decisions with money remaining and with the entire charge returned.
    const cases = [
      [subscription, purchase.order, 'money remains', 'returned'],
      [subscription, renewal.order.id, 'money remains', 'returned'],
      [subscription, 'unrelated', 'money remains', 'returned'],
      ['other', purchase.order, 'unknown', 'unknown'],
      ['other', renewal.order.id, 'unknown', 'unknown'],
      ['other', 'unrelated', 'returned', 'returned'],
      ['unknown', purchase.order, 'unknown', 'unknown'],
      ['unknown', renewal.order.id, 'unknown', 'unknown'],
      ['unknown', 'unrelated', 'unknown', 'returned'],
      [null, purchase.order, 'unknown', 'returned'],
      [null, renewal.order.id, 'unknown', 'returned'],
      [null, 'unrelated', 'unknown', 'returned'],
    ] as const;
    for (const stored of [null, purchase.order]) {
      for (const [sub, order, held, returned] of cases) {
        const row = { ...extra, subscription: sub, order };
        const paid = { ...row, status: 'paid', refunded_amount: null };
        for (const [charge, expected] of [
          [paid, held],
          [row, returned],
        ] as const) {
          const result = judge(
            [charge, renewal, purchase],
            customer,
            subscription,
            id,
            current,
            stored,
            known,
          );
          expect(result.kind, JSON.stringify({ stored, sub, order, status: charge.status })).toBe(
            expected,
          );
        }
      }
    }
  });

  it('ignores empty charges unless they contradict the order or snapshot', () => {
    for (const [sub, order, expected] of [
      [undefined, purchase.order, 'returned'],
      [null, purchase.order, 'returned'],
      ['elsewhere', purchase.order, 'unknown'],
      ['elsewhere', 'ord_unrelated', 'returned'],
    ] as const) {
      const row = { ...extra, subscription: sub, order };
      expect(decision(purchase, row).kind).toBe(expected);
      expect(
        decision(purchase, { ...row, amount_paid: null, status: 'declined', refunded_amount: null })
          .kind,
      ).toBe(expected);
      expect(decision(purchase, { ...row, amount_paid: null, status: 'pending' }).kind).toBe(
        'unknown',
      );
      expect(
        judge([purchase, row], customer, subscription, id, { last_transaction_id: row.id }).kind,
      ).toBe('unknown');
    }
    expect(decision(purchase, { ...extra, subscription: { id: 123 } }).kind).toBe('unknown');
  });

  it.each(['subscription', 'customer'])(
    'rejects an expanded last transaction with a conflicting %s',
    (field) => {
      const current = {
        last_transaction_id: id,
        last_transaction: { id, [field]: { id: 'other' } },
      };
      expect(judge([purchase], customer, subscription, id, current).kind).toBe('unknown');
    },
  );
});

describe('customer transaction pages', () => {
  const pages = [first, second, third, fourth].map(({ items, pagination }) => ({
    items: items.map((row) => ({ ...row, customer })),
    pagination,
  }));
  const read = (responses: unknown[]) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(responses.shift()));
    return { fetcher, result: readCharges(client(fetcher), { customer_id: customer }) };
  };
  it('reads all four recorded pages for one customer', async () => {
    const { result, fetcher } = read([...pages]);
    expect(await result).toEqual(pages.flatMap((page) => page.items));
    expect(fetcher).toHaveBeenCalledTimes(4);
    for (const [index, [url]] of fetcher.mock.calls.entries()) {
      const query = new URL(String(url));
      expect(query.pathname).toBe('/transactions/search');
      expect(query.searchParams.get('customer_id')).toBe(customer);
      expect(query.searchParams.get('page_number')).toBe(String(index + 1));
    }
  });

  const p = second.pagination;
  it.each([
    ['no items', { pagination: p }],
    ['no pagination', { items: second.items }],
    ['wrong page number', { ...second, pagination: { ...p, current_page: 3 } }],
    ['changed total', { ...second, pagination: { ...p, total_records: 8 } }],
    ['wrong next page', { ...second, pagination: { ...p, next_page: 4 } }],
    ['missing next page', { ...second, pagination: { ...p, next_page: undefined } }],
    ['repeated id', { ...second, items: first.items }],
    ['blank id', { ...second, items: [{ id: '  ' }, second.items[1]] }],
    ['too few rows', { ...second, items: second.items.slice(1) }],
    ['early end', { ...second, pagination: { ...p, next_page: null } }],
  ] as const)('rejects %s', async (_fault, bad) => {
    await expect(read([pages[0], bad, pages[2], pages[3]]).result).rejects.toThrow();
  });
});

it('reads a single subscription and requests an immediate cancellation', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(active))
    .mockResolvedValueOnce(Response.json(canceled));
  const provider = client(fetcher);
  expect(await provider.getSubscription(subscription)).toEqual(active);
  expect(await provider.cancelImmediately(subscription)).toEqual(canceled);
  expect(fetcher).toHaveBeenNthCalledWith(
    1,
    `https://example.test/subscriptions?subscription_id=${subscription}`,
    expect.objectContaining({ method: 'GET' }),
  );
  expect(fetcher).toHaveBeenNthCalledWith(
    2,
    `https://example.test/subscriptions/${subscription}/cancel`,
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ mode: 'immediate' }) }),
  );
});

it.each([
  { order_id: 'ord_+&?/' },
  { status: 'refunded' },
  { status: 'partialRefund' },
  { status: 'chargeback' },
] as const)('uses the same complete transaction search with %j', async (filter) => {
  const pages = [first, second, third, fourth];
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(pages.shift()));
  const rows = await readCharges(client(fetcher), filter);
  expect(rows).toHaveLength(7);
  expect(fetcher).toHaveBeenCalledTimes(4);
  for (const [index, [url]] of fetcher.mock.calls.entries()) {
    const query = new URL(String(url));
    expect(query.pathname).toBe('/transactions/search');
    expect(Object.fromEntries(query.searchParams)).toEqual({
      ...filter,
      page_number: String(index + 1),
      page_size: '100',
    });
  }
});

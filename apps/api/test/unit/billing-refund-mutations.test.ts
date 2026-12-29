import { describe, expect, it } from 'vitest';
import { judge } from '../../src/modules/billing/subscription-refunds.js';
import { readCharges } from '../../src/providers/payments/charges.js';
import brand from '../fixtures/creem/checkout-subscription-brand.json' with { type: 'json' };
import start from '../fixtures/creem/checkout-subscription-completed.json' with { type: 'json' };
import pro from '../fixtures/creem/subscription-changed-pro.json' with { type: 'json' };
import partial from '../fixtures/creem/subscription-partial-refund.json' with { type: 'json' };
import first from '../fixtures/creem/transactions-search-page-1.json' with { type: 'json' };
import second from '../fixtures/creem/transactions-search-page-2.json' with { type: 'json' };
import third from '../fixtures/creem/transactions-search-page-3.json' with { type: 'json' };
import fourth from '../fixtures/creem/transactions-search-page-4.json' with { type: 'json' };
import part from '../fixtures/creem/transactions-search-partial-refund.json' with { type: 'json' };

type Raw = Record<string, unknown>;
type Page = { items: Raw[]; pagination: Raw };
const captured = [...first.items, ...second.items, ...third.items, ...fourth.items];
const purchase = third.items.find((row) => row.id === start.order.transaction)!;
const original = { ...purchase, status: 'refunded', refunded_amount: purchase.amount_paid };
const upgrade = { ...pro.last_transaction, customer: pro.customer.id };
const downgrade = part.items.find((row) => row.id === brand.order.transaction)!;

// Replay each history as one customer's search. The later 7000 upgrade had not happened
// at Pro. Brand's purchase itself still shows 2500 retained despite the local refund.
const stories = [
  {
    name: 'Start → Pro',
    current: pro,
    purchase: original.id,
    order: start.order.id,
    retained: 3000,
    rows: captured
      .filter((r) => r.id !== second.items[0]!.id)
      .map((r) => (r.id === upgrade.id ? upgrade : r.id === original.id ? original : r)),
  },
  {
    name: 'Brand → Start',
    current: partial,
    purchase: brand.order.transaction,
    order: brand.order.id,
    retained: 2500,
    rows: captured.map((r) => (r.id === downgrade.id ? downgrade : r)),
  },
];
type Story = (typeof stories)[number];

function pages(rows: Raw[]): Page[] {
  const count = Math.ceil(rows.length / 2);
  return Array.from({ length: count }, (_, i) => ({
    items: rows.slice(i * 2, i * 2 + 2),
    pagination: {
      total_records: rows.length,
      total_pages: count,
      current_page: i + 1,
      next_page: i + 1 === count ? null : i + 2,
      prev_page: i || null,
    },
  }));
}

// The recorded purchases are in our database. Mutated ids are deliberately absent.
const known = {
  subscriptions: new Set(
    captured.flatMap((row) => ('subscription' in row ? row.subscription : [])),
  ),
  once: new Map(captured.filter((row) => row.type === 'payment').map((row) => [row.id, row.order])),
};

async function decide(story: Story, list: Page[], current: Raw = story.current, records = known) {
  const customer = story.current.customer.id;
  const provider = { transactionPage: async (_filter: unknown, n: number) => list[n - 1] };
  const rows = await readCharges(provider, { customer_id: customer }).catch(() => null);
  return rows
    ? judge(rows, customer, story.current.id, story.purchase, current, story.order, records).kind
    : 'rejected';
}

function mutations(row: Raw, field: string, other: unknown) {
  const missing = { ...row };
  delete missing[field];
  return {
    missing,
    null: { ...row, [field]: null },
    blank: { ...row, [field]: ' \t' },
    invalid: { ...row, [field]: false },
    other: { ...row, [field]: other },
  };
}

function* triples<T>(fields: T[]) {
  for (const [i, a] of fields.entries()) {
    for (let j = i + 1; j < fields.length; j++) {
      for (const c of fields.slice(j + 1)) yield [a, fields[j]!, c] as const;
    }
  }
}

interface Cell {
  index: number;
  field: string;
  other: unknown;
}

// Each change builds on the last, including when two fields are on the same row.
function* change(rows: Raw[], { index, field, other }: Cell) {
  for (const next of Object.values(mutations(rows[index]!, field, other))) {
    yield rows.with(index, next);
  }
}

function* permutations(rows: Raw[]): Generator<Raw[]> {
  if (rows.length === 0) yield [];
  for (const [i, row] of rows.entries()) {
    for (const rest of permutations(rows.toSpliced(i, 1))) yield [row, ...rest];
  }
}

for (const story of stories) {
  describe(story.name, () => {
    const { current } = story;
    const rows = story.rows.map((row) => ({ ...row, customer: current.customer.id }));
    const held = rows.find((r) => r.id === current.last_transaction_id)!;
    it('starts with the recorded balance and accepts only a fully refunded history', async () => {
      expect(held.amount_paid - (held.refunded_amount ?? 0)).toBe(story.retained);
      expect(await decide(story, pages(rows))).toBe('money remains');
      const refunded = captured.find((r) => r.id === held.id)!;
      const returned = rows.map((r) => (r === held ? refunded : r));
      const own = returned.filter((r) => 'subscription' in r && r.subscription === current.id);
      expect(await decide(story, pages(own))).toBe('returned');
      expect(await decide(story, pages(returned))).toBe('returned');
      for (const unrelated of [
        { subscription: 'sub_elsewhere', type: 'invoice' },
        { subscription: null, type: 'payment' },
      ]) {
        const paid = {
          ...held,
          ...unrelated,
          id: 'tran_other',
          order: 'ord_other',
          status: 'paid',
          refunded_amount: null,
        };
        const list = pages([paid, ...own]);
        expect(await decide(story, list)).toBe('unknown');
        const records = {
          subscriptions: new Set([...known.subscriptions, 'sub_elsewhere']),
          once: new Map([...known.once, ['tran_other', 'ord_other']]),
        };
        expect(await decide(story, list, current, records)).toBe('returned');
      }
    });

    it('never returns the money on a single field change in any row', async () => {
      let count = 0;
      for (const [i, row] of rows.entries()) {
        const fields = {
          id: 'tran_other',
          order: 'ord_other',
          subscription: 'sub_other',
          customer: 'cust_other',
          type: row.type === 'payment' ? 'invoice' : 'payment',
          status: row.status === 'refunded' ? 'paid' : 'refunded',
          amount_paid: row.refunded_amount === row.amount_paid ? 1 : row.refunded_amount || 1,
          refunded_amount: row.refunded_amount === row.amount_paid ? 0 : row.amount_paid,
        };
        for (const [field, other] of Object.entries(fields)) {
          for (const [fault, changed] of Object.entries(mutations(row, field, other))) {
            const list = pages(rows);
            list[Math.floor(i / 2)]!.items[i % 2] = changed;
            const result = await decide(story, list);
            expect(result, [row.id, field, fault].join(' ')).not.toBe('returned');
            count++;
          }
        }
      }
      expect(count).toBe(rows.length * 8 * 5);
    });

    const cells = rows.flatMap((row, index) =>
      Object.entries({
        id: 'tran_other',
        order: 'ord_other',
        subscription: 'sub_other',
        type: row.type === 'payment' ? 'invoice' : 'payment',
      }).map(([field, other]) => ({ index, field, other })),
    );
    it('never returns the money on two identity field changes across any rows', async () => {
      let count = 0;
      for (const [i, a] of cells.entries()) {
        for (const b of cells.slice(i + 1)) {
          const changed: Raw[] = [...rows];
          for (const [first, row] of Object.entries(mutations(rows[a.index]!, a.field, a.other))) {
            changed[a.index] = row;
            // Apply the second fault to the first one's result when they share a row.
            const base = a.index === b.index ? row : rows[b.index]!;
            for (const [second, next] of Object.entries(mutations(base, b.field, b.other))) {
              changed[b.index] = next;
              const result = await decide(story, pages(changed));
              expect(
                result,
                [a.index, a.field, first, b.index, b.field, second].join(' '),
              ).not.toBe('returned');
              count++;
            }
          }
        }
      }
      expect(count).toBe(rows.length === 6 ? 6900 : 9450);
    });

    it.each([false, true])(
      'checks triples across any two rows and the last transaction references (nested = %s)',
      { timeout: 25000 },
      async (nested) => {
        // Prefer the refunded purchase itself as a plausible stale last charge.
        const older = story.purchase !== held.id ? story.purchase : original.id;
        const fields = [
          ...cells,
          { index: rows.length, field: 'last_transaction_id', other: older },
          ...(nested
            ? Object.entries({
                id: older,
                order: 'ord_other',
                subscription: 'sub_other',
                customer: 'cust_other',
                type: 'payment',
              }).map(([field, other]) => ({ index: rows.length + 1, field, other }))
            : [{ index: rows.length, field: 'last_transaction', other: { id: older } }]),
        ];
        const base: Raw[] = [...rows, current];
        if (nested) base.push(current.last_transaction);
        let count = 0;
        for (const [a, b, c] of triples(fields)) {
          if (c.index < rows.length && a.index !== b.index && b.index !== c.index) continue;
          // The nested pass adds only combinations not already covered by the first pass.
          if (nested && c.index <= rows.length) continue;
          for (const one of change(base, a)) {
            for (const two of change(one, b)) {
              for (const three of change(two, c)) {
                const expanded = nested ? three.pop() : undefined;
                const top = three.pop()!;
                const snapshot = nested ? { ...top, last_transaction: expanded } : top;
                if ((await decide(story, pages(three), snapshot)) === 'returned') {
                  throw new Error(JSON.stringify({ a, b, c, three, snapshot }));
                }
                count++;
              }
            }
          }
        }
        const expected = rows.length === 6 ? [165000, 220000] : [227500, 291250];
        expect(count).toBe(expected[Number(nested)]);
      },
    );

    it('never treats a removal or duplicate as a refund, even with new totals', async () => {
      for (const [i, row] of rows.entries()) {
        for (const replacement of [[], [row, row]]) {
          const list = pages(rows);
          list[Math.floor(i / 2)]!.items.splice(i % 2, 1, ...replacement);
          expect(await decide(story, list)).toBe('rejected');
          const consistent = pages(rows.toSpliced(i, 1, ...replacement));
          expect(await decide(story, consistent)).not.toBe('returned');
        }
      }
    });

    it('retains the money in every row order across pages', async () => {
      let count = 0;
      for (const order of permutations(rows)) {
        if (order.every((row, i) => row === rows[i])) continue;
        expect(await decide(story, pages(order))).toBe('money remains');
        count++;
      }
      expect(count).toBe(rows.length === 6 ? 719 : 5039);
    });

    it('never returns money on a broken pagination field on any page', async () => {
      for (const [i, page] of pages(rows).entries()) {
        for (const field of Object.keys(page.pagination)) {
          for (const [fault, changed] of Object.entries(mutations(page.pagination, field, 99))) {
            const list = pages(rows);
            list[i]!.pagination = changed;
            const result = await decide(story, list);
            const label = [i + 1, field, fault].join(' ');
            expect(result, label).not.toBe('returned');
            if (!(fault === 'null' && page.pagination[field] === null)) {
              expect(result, label).toBe('rejected');
            }
          }
        }
      }
    });
  });
}

const proStory = stories[0]!;
const stale = { last_transaction_id: original.id };
const separate = { ...upgrade, order: 'ord_separate' };
const another = { subscription: 'sub_other' };
const once = { subscription: null, type: 'payment' };
it('keeps unrecognized charges even if the order is absent from search', async () => {
  const paid = { ...upgrade, ...another };
  const rows = [{ ...original, order: null }, paid];
  expect(await decide(proStory, pages(rows), stale)).toBe('unknown');
  expect(await decide(proStory, pages([{ ...original, order: 'ord_wrong' }]), stale)).toBe(
    'unknown',
  );
  for (const last of [
    { ...original, subscription: null },
    separate,
    { ...separate, subscription: null },
  ]) {
    const current = { last_transaction: { ...last, order: { id: last.order } } };
    const linked: Raw[] = [
      { ...original, order: null },
      { ...paid, id: 'tran_split', order: last.order },
    ];
    if (last.id === separate.id) linked.push({ ...original, id: separate.id, order: null });
    expect(judge(linked, pro.customer.id, pro.id, original.id, current).kind).toBe('unknown');
  }
});

it('does not infer a known one-time purchase from blank orders', async () => {
  const paid = { ...upgrade, ...once, order: { id: '  ' } };
  expect(await decide(proStory, pages([{ ...original, order: '  ' }, paid]), stale)).toBe(
    'unknown',
  );
});

it('rejects an unrecognized paid row in either direction, including on a shared order', async () => {
  for (const change of [another, once, { subscription: { id: ' ' } }]) {
    const otherOrder = { ...separate, ...change };
    expect(await decide(proStory, pages([original, otherOrder]))).toBe('unknown');
    const shared = { ...upgrade, order: { id: original.order }, ...change };
    for (const rows of [
      [original, shared],
      [shared, original],
    ]) {
      expect(await decide(proStory, pages(rows), stale)).toBe('unknown');
    }
    const renewal = { ...original, id: 'tran_renewal', order: separate.order };
    expect(await decide(proStory, pages([original, otherOrder, renewal]), stale)).toBe('unknown');
  }
});

it('can only exclude a misattributed paid charge when the database knows that subscription', async () => {
  const list = pages([original, { ...separate, ...another }]);
  expect(await decide(proStory, list, stale)).toBe('unknown');
  const records = { ...known, subscriptions: new Set([another.subscription]) };
  expect(await decide(proStory, list, stale, records)).toBe('returned');
  expect(await decide(proStory, list, pro, records)).toBe('unknown');
  const shared = pages([
    { ...original, order: null },
    { ...upgrade, ...another },
  ]);
  expect(await decide(proStory, shared, stale, records)).toBe('unknown');
});

// Even with an empty database of other purchases these replies look like a genuine full refund.
const exceptions = [
  [
    'Pro, stale last id and a separate charge omitted with consistent totals',
    proStory,
    stale,
    [original],
  ],
  [
    'Pro, both status and total report a full refund',
    proStory,
    pro,
    [original, { ...upgrade, status: 'refunded', refunded_amount: 3000 }],
  ],
  ['Brand, both status and total report a full refund', stories[1]!, partial, [first.items[0]!]],
] as const;
it.each(exceptions)('cannot distinguish %s', async (_reason, story, current, rows) => {
  expect(
    await decide(story, pages([...rows]), current, { subscriptions: new Set(), once: new Map() }),
  ).toBe('returned');
});

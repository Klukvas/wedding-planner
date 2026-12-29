import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { readCharges } from '../../src/providers/payments/charges.js';

type Page = { items: { id: string }[]; pagination: Record<string, number | null> };
const capture = (suffix: string): Page =>
  JSON.parse(
    readFileSync(new URL('../fixtures/creem/' + suffix + '.json', import.meta.url), 'utf8'),
  );
const searches = [
  [1, 2, 3, 4].map((n) => capture('transactions-search-page-' + n)),
  [1, 2].map((n) => capture('subscriptions-search-page-' + n)),
  ...['paid', 'downgrade', 'partial-refund', 'refunded'].map((name) => [
    capture('transactions-search-' + name),
  ]),
  [capture('subscriptions-search')],
  [capture('subscriptions-search-start')],
];
const read = (pages: Page[]) =>
  readCharges({ transactionPage: async (_, n) => pages[n - 1] }, { customer_id: 'customer' });

it('accepts the pagination of all twelve recorded pages, including six single-page lists', async () => {
  for (const pages of searches) {
    expect(await read(pages)).toEqual(pages.flatMap((page) => page.items));
  }
});

it('rejects empty answers and short intermediate pages even if the final row count fits', async () => {
  const [one, two, ...rest] = searches[0]!;
  await expect(
    read([
      {
        items: [],
        pagination: {
          current_page: 1,
          next_page: null,
          prev_page: null,
          total_records: 0,
          total_pages: 1,
        },
      },
    ]),
  ).rejects.toThrow();
  await expect(
    read([
      one!,
      { ...two!, items: two!.items.slice(1) },
      rest[0]!,
      { ...rest[1]!, items: [two!.items[0]!, ...rest[1]!.items] },
    ]),
  ).rejects.toThrow();
});

it('rejects every single and paired pagination fault within and across captured pages', async () => {
  let singles = 0;
  let pairs = 0;
  for (const pages of searches) {
    const fields = pages.flatMap(({ pagination }, i) =>
      Object.entries(pagination).map(([key, value]) => {
        // Keep every mutation distinct, including at the two null boundaries.
        const changes = [
          undefined,
          false,
          ' ',
          value === null ? 1 : null,
          value === null ? 2 : value + 1,
        ];
        return changes.map((change) => (list: Page[]) => {
          const page = list[i]!;
          const changed = { ...page.pagination, [key]: change };
          if (change === undefined) delete changed[key];
          return list.with(i, { ...page, pagination: changed as Page['pagination'] });
        });
      }),
    );
    const rejected = async (list: Page[]) => {
      if (
        await read(list).then(
          () => true,
          () => false,
        )
      ) {
        throw new Error(JSON.stringify(list.map((p) => p.pagination)));
      }
    };
    for (const [i, changes] of fields.entries()) {
      for (const change of changes) {
        const single = change(pages);
        await rejected(single);
        singles++;
        for (const other of fields.slice(i + 1)) {
          for (const next of other) {
            await rejected(next(single));
            pairs++;
          }
        }
      }
    }
  }
  expect({ singles, pairs }).toEqual({ singles: 300, pairs: 7375 });
});

import { z } from 'zod';
import { providerId as id, type ChargeFilter, type PaymentProvider } from './payments.js';

export type Charge = Record<string, unknown> & { id: string };
const page = z.object({
  items: z.array(z.looseObject({ id })),
  pagination: z.object({
    total_records: z.int().nonnegative(),
    total_pages: z.int().nonnegative(),
    prev_page: z.int().nullable(),
    current_page: z.int(),
    next_page: z.int().nullable(),
  }),
});

/** A partial list can hide a paid renewal. Validate every page before using any charge. */
export async function readCharges(
  provider: Pick<PaymentProvider, 'transactionPage'>,
  filter: ChargeFilter,
) {
  const charges = new Map<string, Charge>();
  let total: number | undefined;
  let size: number | undefined;
  for (let n = 1; ; n++) {
    const { items, pagination: p } = page.parse(await provider.transactionPage(filter, n));
    // Only a status scan can legitimately find no transactions.
    if (!items.length) {
      if (
        'status' in filter &&
        n === 1 &&
        p.current_page === 1 &&
        p.total_records === 0 &&
        p.total_pages <= 1 &&
        p.prev_page === null &&
        p.next_page === null
      )
        return [];
      throw new Error('Empty transaction page');
    }
    total ??= p.total_records;
    // The provider may cap the page size. Only the final page may be shorter.
    size ??= items.length;
    const pages = Math.ceil(total / size);
    if (
      p.current_page !== n ||
      p.total_records !== total ||
      p.total_pages !== pages ||
      p.prev_page !== (n === 1 ? null : n - 1) ||
      p.next_page !== (n === pages ? null : n + 1) ||
      items.length !== Math.min(size, total - charges.size)
    )
      throw new Error('Inconsistent page');
    for (const item of items) {
      if (charges.has(item.id)) throw new Error('Repeated transaction');
      charges.set(item.id, item);
    }
    if (p.next_page === null) {
      if (charges.size !== total) throw new Error('Incomplete transaction list');
      return [...charges.values()];
    }
  }
}

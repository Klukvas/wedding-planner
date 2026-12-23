/** The entrance list: guests by surname in the order of the document's language. */
import type { Locale } from '@wp/config/locales';

export interface ListGuest {
  firstName: string;
  lastName: string;
  table: string | null;
}

export type ListRow =
  { kind: 'letter'; letter: string } | { kind: 'guest'; name: string; table: string | null };

/** Surname first; a guest without one stands under the first name. */
export function entranceList(guests: readonly ListGuest[], locale: Locale): ListRow[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'variant' });
  const base = new Intl.Collator(locale, { sensitivity: 'base' });
  const key = (g: ListGuest) => [g.lastName.trim(), g.firstName.trim()].filter(Boolean);
  const sorted = guests
    .map((guest) => ({ parts: key(guest), table: guest.table }))
    .filter((g) => g.parts.length > 0)
    .sort(
      (a, b) =>
        collator.compare(a.parts[0]!, b.parts[0]!) ||
        collator.compare(a.parts[1] ?? '', b.parts[1] ?? ''),
    );
  const rows: ListRow[] = [];
  let letter = '';
  for (const guest of sorted) {
    const initial = [...guest.parts[0]!][0]!.toLocaleUpperCase(locale);
    if (base.compare(initial, letter) !== 0) {
      letter = initial;
      rows.push({ kind: 'letter', letter });
    }
    rows.push({ kind: 'guest', name: guest.parts.join(' '), table: guest.table });
  }
  return rows;
}

/**
 * Splits rows into pages of columns. A letter never closes a column, and a column that starts
 * inside a letter repeats it. `perColumn` counts single rows; `sizeOf` says how many of them a
 * taller row takes.
 */
export function paginateList(
  rows: readonly ListRow[],
  perColumn: number,
  columns = 2,
  sizeOf: (row: ListRow) => number = () => 1,
): ListRow[][][] {
  const all: ListRow[][] = [];
  let column: ListRow[] = [];
  let used = 0;
  let letter: ListRow | null = null;
  const close = () => {
    all.push(column);
    column = [];
    used = 0;
  };
  const push = (row: ListRow) => {
    column.push(row);
    used += sizeOf(row);
  };
  rows.forEach((row, i) => {
    if (row.kind === 'letter') {
      letter = row;
      const next = rows[i + 1];
      if (column.length > 0 && used + sizeOf(row) + (next ? sizeOf(next) : 0) > perColumn) close();
    } else if (used + sizeOf(row) > perColumn) {
      close();
      if (letter) push(letter);
    }
    push(row);
  });
  if (column.length > 0) close();
  const pages: ListRow[][][] = [];
  for (let i = 0; i < all.length; i += columns) pages.push(all.slice(i, i + columns));
  return pages;
}

/** "2" before "10", and "A" tables after the numbers. */
export function compareTables(a: string, b: string): number {
  return new Intl.Collator('en', { numeric: true }).compare(a, b);
}

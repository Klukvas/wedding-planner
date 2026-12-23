/**
 * What the kitchen has to cook and where to carry it. Declined guests are left out; guests who
 * have not answered are counted apart, because they may still come.
 */
import { compareTables } from './lists.js';

export interface KitchenGuest {
  name: string;
  ageGroup: 'adult' | 'infant' | 'child' | 'teen';
  status: 'attending' | 'pending' | 'declined';
  dishId: string | null;
  /** The number on the table; null without a seat, and at a table nobody numbered. */
  table: string | null;
  /** Tells tables apart where numbers repeat or are missing. */
  tableId?: string | null;
  seat: number | null;
  /** Allergy or diet note; null when there is none or it must not be shown. */
  dietary: string | null;
}

export interface KitchenDish {
  id: string;
  label: string;
  isChildMenu: boolean;
}

export interface Allergy {
  text: string;
  count: number;
  /** Who and where, for serving; empty when names are not wanted. */
  people: { name: string; seat: number | null }[];
}

export interface KitchenTable {
  /** Both null for guests without a seat. */
  tableId: string | null;
  table: string | null;
  /** Confirmed, so they are cooked for. */
  guests: number;
  /** Seated but not yet answered: with `guests`, everyone expected at the table. */
  pending: number;
  children: number;
  dishes: Record<string, number>;
  noDish: number;
  allergies: Allergy[];
}

export interface KitchenSummary {
  attending: number;
  pending: number;
  ages: Record<KitchenGuest['ageGroup'], number>;
  dishes: (KitchenDish & { count: number })[];
  noDish: number;
  childMenus: number;
  tables: KitchenTable[];
  allergies: number;
}

const normal = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, ' ').trim();

function addAllergy(list: Allergy[], guest: KitchenGuest, withNames: boolean): void {
  const text = guest.dietary!.replace(/\s+/g, ' ').trim();
  let entry = list.find((a) => normal(a.text) === normal(text));
  if (!entry) list.push((entry = { text, count: 0, people: [] }));
  entry.count += 1;
  if (withNames) entry.people.push({ name: guest.name, seat: guest.seat });
}

export function kitchenSummary(
  guests: readonly KitchenGuest[],
  menu: readonly KitchenDish[],
  { withNames }: { withNames: boolean },
): KitchenSummary {
  const dishes = menu.map((dish) => ({ ...dish, count: 0 }));
  const byId = new Map(dishes.map((d) => [d.id, d]));
  const tables = new Map<string | null, KitchenTable>();
  const summary: KitchenSummary = {
    attending: 0,
    pending: 0,
    ages: { adult: 0, teen: 0, child: 0, infant: 0 },
    dishes,
    noDish: 0,
    childMenus: 0,
    tables: [],
    allergies: 0,
  };
  for (const guest of guests) {
    if (guest.status === 'declined') continue;
    const tableId = guest.tableId ?? null;
    const key = tableId ?? guest.table;
    let table = tables.get(key);
    if (!table) {
      table = {
        tableId,
        table: guest.table,
        guests: 0,
        pending: 0,
        children: 0,
        dishes: {},
        noDish: 0,
        allergies: [],
      };
      tables.set(key, table);
    }
    if (guest.dietary) {
      addAllergy(table.allergies, guest, withNames);
      summary.allergies += 1;
    }
    if (guest.status === 'pending') {
      summary.pending += 1;
      table.pending += 1;
      continue;
    }
    summary.attending += 1;
    summary.ages[guest.ageGroup] += 1;
    table.guests += 1;
    if (guest.ageGroup !== 'adult') table.children += 1;
    const dish = guest.dishId ? byId.get(guest.dishId) : undefined;
    if (dish) {
      dish.count += 1;
      table.dishes[dish.id] = (table.dishes[dish.id] ?? 0) + 1;
      if (dish.isChildMenu) summary.childMenus += 1;
    } else {
      summary.noDish += 1;
      table.noDish += 1;
    }
  }
  // Numbered tables, then those without a number, then guests without a seat.
  const rank = (t: KitchenTable) => (t.table !== null ? 0 : t.tableId !== null ? 1 : 2);
  summary.tables = [...tables.values()].sort(
    (a, b) => rank(a) - rank(b) || compareTables(a.table ?? '', b.table ?? ''),
  );
  return summary;
}

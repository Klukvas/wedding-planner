import type { SyntheticGuest, SyntheticHousehold } from './guests.js';

export const HALL = { widthCm: 3000, heightCm: 2200, gridCm: 20 };

export interface SyntheticElement {
  id: string;
  type: 'round' | 'banquet' | 'stage' | 'dance_floor' | 'bar' | 'column';
  x: number;
  y: number;
  w: number;
  h: number;
  seatCount: number;
  tableLabel: string | null;
  text: string | null;
  shapeParams: Record<string, number>;
}

const element = (
  id: string,
  type: SyntheticElement['type'],
  x: number,
  y: number,
  w: number,
  h: number,
  extra: Partial<SyntheticElement> = {},
): SyntheticElement => ({
  id,
  type,
  x,
  y,
  w,
  h,
  seatCount: 0,
  tableLabel: null,
  text: null,
  shapeParams: {},
  ...extra,
});

/** A head table under the stage, 17 round tables in two wings and one opposite the stage. */
export function buildHall(prefix: string): SyntheticElement[] {
  const elements = [
    element(`${prefix}-stage`, 'stage', 1500, 140, 700, 200, { text: 'Сцена' }),
    element(`${prefix}-t01`, 'banquet', 1500, 440, 500, 100, {
      seatCount: 10,
      tableLabel: '1',
      shapeParams: { modules: 2 },
    }),
    element(`${prefix}-dance`, 'dance_floor', 1500, 980, 640, 560, { text: 'Танцмайданчик' }),
    element(`${prefix}-bar`, 'bar', 1500, 2080, 460, 90, { text: 'Бар' }),
    element(`${prefix}-col1`, 'column', 940, 1500, 60, 60),
    element(`${prefix}-col2`, 'column', 2060, 1500, 60, 60),
  ];
  const round = (number: number, x: number, y: number) =>
    element(`${prefix}-t${String(number).padStart(2, '0')}`, 'round', x, y, 180, 180, {
      seatCount: 9,
      tableLabel: String(number),
    });
  let number = 2;
  for (const y of [500, 880, 1260, 1640]) {
    for (const x of [320, 700, 2300, 2680]) elements.push(round(number++, x, y));
  }
  elements.push(round(number, 1500, 1640));
  return elements;
}

export interface SyntheticSeat {
  guestId: string;
  elementId: string;
  seatIndex: number;
}

/**
 * Seats exactly `count` guests who have not declined, confirmed ones first, keeping every
 * household at one table where it fits.
 */
export function seatGuests(
  households: SyntheticHousehold[],
  elements: SyntheticElement[],
  count: number,
): SyntheticSeat[] {
  const tables = elements
    .filter((e) => e.seatCount > 0)
    .map((e) => ({ id: e.id, size: e.seatCount, taken: 0 }));
  const seats: SyntheticSeat[] = [];
  const groups: SyntheticGuest[][] = [
    ...households.filter((h) => h.responded),
    ...households.filter((h) => !h.responded),
  ].map((h) => h.guests.filter((g) => g.reply !== 'declined'));

  let left = count;
  for (const group of groups) {
    if (left === 0) break;
    const members = group.slice(0, left);
    for (let start = 0; start < members.length;) {
      const need = members.length - start;
      const table =
        tables.find((t) => t.size - t.taken >= need) ?? tables.find((t) => t.taken < t.size);
      if (!table) throw new Error('The hall has too few seats');
      for (const guest of members.slice(start, start + (table.size - table.taken))) {
        seats.push({ guestId: guest.id, elementId: table.id, seatIndex: table.taken++ });
        start += 1;
      }
    }
    left -= members.length;
  }
  if (left !== 0) throw new Error(`Only ${count - left} guests can be seated`);
  return seats;
}

export interface SyntheticRule {
  type: 'apart' | 'together';
  households: [string, string];
}

/** Rules that the seating above already satisfies. */
export function buildRules(
  households: SyntheticHousehold[],
  seats: SyntheticSeat[],
): SyntheticRule[] {
  const tableOf = new Map(seats.map((s) => [s.guestId, s.elementId]));
  const tablesOf = (h: SyntheticHousehold) =>
    new Set(h.guests.map((g) => tableOf.get(g.id)).filter((t) => t !== undefined));
  const seated = households
    .map((h) => ({ id: h.id, tables: tablesOf(h) }))
    .filter((h) => h.tables.size === 1);
  const rules: SyntheticRule[] = [];
  const used = new Set<string>();
  for (const type of ['together', 'together', 'apart', 'apart'] as const) {
    for (const a of seated) {
      const b = seated.find(
        (other) =>
          other.id !== a.id &&
          !used.has(other.id) &&
          (type === 'together') === [...a.tables][0]?.startsWith([...other.tables][0]!),
      );
      if (b && !used.has(a.id)) {
        used.add(a.id).add(b.id);
        rules.push({ type, households: [a.id, b.id] });
        break;
      }
    }
  }
  return rules;
}

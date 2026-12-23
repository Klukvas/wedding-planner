/**
 * "Suggest seating": a deterministic greedy proposal, never a write.
 *
 * Hard constraints: `apart` pairs never share a table, a seat holds one guest, locked tables are
 * left as they are, declined guests are not moved or seated, and a small child is never put at a
 * table without an adult of the same household. `together` and households are kept whole as long
 * as some table allows it; otherwise they are split and reported in `unmet`.
 */
import { apartPairs, expandRule } from './rules.js';
import { pickSeats, type TableSeat } from './pick.js';
import { byText, type GuestRef, type Placement, type Rule } from './types.js';

export interface AutoseatTable {
  id: string;
  label?: string | null;
  locked?: boolean;
  /** Seat positions from `seatsOf`; the length is the seat count. */
  seats: readonly TableSeat[];
}

export interface AutoseatGuest extends GuestRef {
  ageGroup: 'adult' | 'infant' | 'child' | 'teen';
  side?: string | null;
  group?: string | null;
  declined?: boolean;
}

export interface AutoseatInput {
  tables: readonly AutoseatTable[];
  guests: readonly AutoseatGuest[];
  rules: readonly Rule[];
  placements: readonly Placement[];
  /** Also rearrange guests who already sit at unlocked tables. */
  reseat?: boolean;
}

export type UnseatedReason = 'no_free_seats' | 'apart_rule' | 'child_without_adult';

export type Unmet =
  | { kind: 'together'; ruleId: string; guestIds: string[] }
  | { kind: 'household'; householdId: string; guestIds: string[] };

export interface AutoseatResult {
  /** Only guests whose seat differs from before. */
  placements: Placement[];
  /** Guests who had a seat and get none (possible only with `reseat`). */
  removed: string[];
  unseated: { guestId: string; reason: UnseatedReason }[];
  unmet: Unmet[];
}

const MAX_REARRANGEMENTS = 60;

const needsAdult = (guest: AutoseatGuest) =>
  guest.ageGroup === 'infant' || guest.ageGroup === 'child';

interface Unit {
  guests: AutoseatGuest[];
  /** Clusters of the same together rule or household, to keep split pieces close. */
  key: string;
}

interface Table {
  id: string;
  order: number;
  locked: boolean;
  seats: readonly TableSeat[];
  taken: Map<number, string>;
}

const labelNumber = (label: string | null | undefined) => {
  const value = Number.parseInt(label ?? '', 10);
  return Number.isNaN(value) ? Number.MAX_SAFE_INTEGER : value;
};

export function autoseat(input: AutoseatInput): AutoseatResult {
  const guests = new Map(
    [...input.guests].sort((a, b) => byText(a.id, b.id)).map((g) => [g.id, g]),
  );
  const all = [...guests.values()];
  const eligible = all.filter((g) => !g.declined);
  const apart = apartPairs(input.rules, eligible);

  const tables: Table[] = [...input.tables]
    .sort((a, b) => labelNumber(a.label) - labelNumber(b.label) || byText(a.id, b.id))
    .map((t, order) => ({
      id: t.id,
      order,
      locked: t.locked ?? false,
      seats: t.seats,
      taken: new Map(),
    }));
  const tableById = new Map(tables.map((t) => [t.id, t]));
  const open = tables.filter((t) => !t.locked);

  const before = new Map<string, Placement>();
  const seatOf = new Map<string, { table: Table; index: number }>();
  const sit = (guestId: string, table: Table, index: number) => {
    table.taken.set(index, guestId);
    seatOf.set(guestId, { table, index });
  };
  const stand = (guestId: string) => {
    const seat = seatOf.get(guestId);
    if (!seat) return;
    seat.table.taken.delete(seat.index);
    seatOf.delete(guestId);
  };
  for (const placement of input.placements) {
    const table = tableById.get(placement.elementId);
    if (!table || !guests.has(placement.guestId)) continue;
    before.set(placement.guestId, placement);
    const moves = input.reseat && !table.locked && !guests.get(placement.guestId)!.declined;
    if (!moves) sit(placement.guestId, table, placement.seatIndex);
  }

  // Households joined by `together` rules form one cluster.
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const up = parent.get(id) ?? id;
    if (up === id) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  };
  const togetherRules = input.rules.filter((r) => r.type === 'together');
  const named = new Set<string>();
  for (const rule of togetherRules) {
    const ids = expandRule(rule, eligible).flat();
    ids.forEach((id) => named.add(id));
    const roots = ids.map((id) => find(guests.get(id)!.householdId)).sort(byText);
    roots.forEach((root) => parent.set(root, roots[0]!));
  }

  const clusters = new Map<string, AutoseatGuest[]>();
  for (const guest of eligible) {
    if (seatOf.has(guest.id)) continue;
    const key = find(guest.householdId);
    clusters.set(key, [...(clusters.get(key) ?? []), guest]);
  }

  /** Splits guests who must be apart; adults come first so children can follow one. */
  const peaceful = (members: AutoseatGuest[]): AutoseatGuest[][] => {
    const groups: AutoseatGuest[][] = [];
    const ordered = [...members].sort((a, b) => Number(needsAdult(a)) - Number(needsAdult(b)));
    for (const guest of ordered) {
      const fits = (group: AutoseatGuest[]) => !group.some((o) => apart.get(guest.id)?.has(o.id));
      const own = groups.find((g) => fits(g) && g.some((o) => o.householdId === guest.householdId));
      const target = own ?? groups.find(fits);
      if (target) target.push(guest);
      else groups.push([guest]);
    }
    return groups;
  };

  const mates = new Map<string, Set<Table>>();
  for (const guest of eligible) {
    const seat = seatOf.get(guest.id);
    if (!seat) continue;
    const key = find(guest.householdId);
    mates.set(key, (mates.get(key) ?? new Set()).add(seat.table));
  }
  const queue: Unit[] = [...clusters].flatMap(([key, members]) =>
    peaceful(members).map((group) => ({ key, guests: group })),
  );
  const constrained = (u: Unit) => Number(u.guests.some((g) => apart.has(g.id)));
  queue.sort(
    (a, b) =>
      Number(mates.has(b.key)) - Number(mates.has(a.key)) ||
      b.guests.length - a.guests.length ||
      constrained(b) - constrained(a) ||
      byText(a.guests[0]!.group ?? '', b.guests[0]!.group ?? '') ||
      byText(a.guests[0]!.id, b.guests[0]!.id),
  );

  const free = (table: Table) => table.seats.length - table.taken.size;
  const hostile = (table: Table, members: AutoseatGuest[]) =>
    members.some((guest) => {
      const enemies = apart.get(guest.id);
      if (!enemies) return false;
      for (const other of table.taken.values()) if (enemies.has(other)) return true;
      return false;
    });
  const unguarded = (table: Table, members: AutoseatGuest[]) =>
    members.some(
      (child) =>
        needsAdult(child) &&
        !members.some((g) => !needsAdult(g) && g.householdId === child.householdId) &&
        eligible.some((g) => !needsAdult(g) && g.householdId === child.householdId) &&
        !eligible.some(
          (g) =>
            !needsAdult(g) &&
            g.householdId === child.householdId &&
            seatOf.get(g.id)?.table === table,
        ),
    );
  const accepts = (table: Table, members: AutoseatGuest[]) =>
    free(table) >= members.length && !hostile(table, members) && !unguarded(table, members);

  const score = (table: Table, unit: Unit) => {
    let value = 0;
    const [first] = unit.guests;
    for (const id of table.taken.values()) {
      const other = guests.get(id)!;
      if (find(other.householdId) === unit.key) value += 1000;
      if (first!.group && other.group === first!.group) value += 20;
      if (first!.side && other.side === first!.side) value += 2;
    }
    // Best fit: fill started tables before opening new ones.
    return value - (free(table) - unit.guests.length);
  };
  const best = (unit: Unit, skip?: Table): Table | null => {
    let found: Table | null = null;
    let top = -Infinity;
    for (const table of open) {
      if (table === skip || !accepts(table, unit.guests)) continue;
      const value = score(table, unit);
      if (value > top) [found, top] = [table, value];
    }
    return found;
  };

  /** Units seated by this run, which may still be rearranged. */
  const placed: { unit: Unit; table: Table }[] = [];
  const seatUnit = (unit: Unit, table: Table) => {
    const near = table.seats.filter((s) => {
      const id = table.taken.get(s.index);
      return id !== undefined && find(guests.get(id)!.householdId) === unit.key;
    });
    const indexes = pickSeats(table.seats, new Set(table.taken.keys()), unit.guests.length, near)!;
    unit.guests.forEach((guest, i) => sit(guest.id, table, indexes[i]!));
  };
  const place = (unit: Unit, table: Table) => {
    seatUnit(unit, table);
    placed.push({ unit, table });
  };

  /** Tied to seats it must stay next to: family already there, or other pieces of a split. */
  const anchored = (key: string) =>
    mates.has(key) || placed.filter((p) => p.unit.key === key).length > 1;

  let rearrangements = 0;
  /** Moves earlier units of this run elsewhere until the new one fits at some table. */
  const makeRoom = (unit: Unit): boolean => {
    const space = open.reduce((sum, t) => sum + free(t), 0);
    if (space < unit.guests.length || rearrangements >= MAX_REARRANGEMENTS) return false;
    rearrangements += 1;
    for (const table of open) {
      if (table.seats.length < unit.guests.length) continue;
      const snapshot = placed
        .filter((p) => p.table === table && !anchored(p.unit.key))
        .map((p) => ({
          entry: p,
          seats: p.unit.guests.map((g) => [g.id, seatOf.get(g.id)!] as const),
        }))
        .sort((a, b) => a.seats.length - b.seats.length);
      const moved: typeof snapshot = [];
      for (const candidate of snapshot) {
        if (accepts(table, unit.guests)) break;
        const { entry } = candidate;
        entry.unit.guests.forEach((g) => stand(g.id));
        const other = best(entry.unit, table);
        if (other) {
          seatUnit(entry.unit, other);
          entry.table = other;
          moved.push(candidate);
        } else {
          candidate.seats.forEach(([id, seat]) => sit(id, seat.table, seat.index));
        }
      }
      if (accepts(table, unit.guests)) {
        place(unit, table);
        return true;
      }
      for (const { entry, seats } of moved.reverse()) {
        entry.unit.guests.forEach((g) => stand(g.id));
        seats.forEach(([id, seat]) => sit(id, seat.table, seat.index));
        entry.table = table;
      }
    }
    return false;
  };

  const unseated = new Map<string, UnseatedReason>();
  const reasonFor = (members: AutoseatGuest[]): UnseatedReason => {
    const withSpace = open.filter((t) => free(t) > 0);
    if (withSpace.length === 0) return 'no_free_seats';
    return withSpace.some((t) => !hostile(t, members)) ? 'child_without_adult' : 'apart_rule';
  };

  /** Smaller pieces of a unit that fits nowhere, or null when it cannot shrink. */
  const split = (unit: Unit): Unit[] | null => {
    const households = [...new Set(unit.guests.map((g) => g.householdId))];
    if (households.length > 1) {
      return households
        .map((id) => ({ key: unit.key, guests: unit.guests.filter((g) => g.householdId === id) }))
        .sort((a, b) => b.guests.length - a.guests.length);
    }
    if (unit.guests.length === 1) return null;
    const roomiest = Math.max(
      0,
      ...open.filter((t) => !hostile(t, unit.guests)).map((t) => free(t)),
    );
    const size = Math.max(1, Math.min(roomiest, unit.guests.length - 1));
    // Guests named by a together rule go first, then adults spread over the pieces.
    const ordered = [...unit.guests].sort(
      (a, b) => Number(named.has(b.id)) - Number(named.has(a.id)),
    );
    const adults = ordered.filter((g) => !needsAdult(g));
    const children = ordered.filter(needsAdult);
    const count = Math.ceil(ordered.length / size);
    const pieces: AutoseatGuest[][] = Array.from({ length: count }, () => []);
    if (children.length > 0) {
      for (const piece of pieces) if (adults.length > 0) piece.push(adults.shift()!);
    }
    const rest = [...children, ...adults];
    for (const piece of pieces) {
      while (piece.length < size && rest.length > 0) piece.push(rest.shift()!);
    }
    return pieces.filter((p) => p.length > 0).map((p) => ({ key: unit.key, guests: p }));
  };

  while (queue.length > 0) {
    const unit = queue.shift()!;
    const table = best(unit);
    if (table) {
      place(unit, table);
      continue;
    }
    if (makeRoom(unit)) continue;
    const pieces = split(unit);
    if (pieces) queue.unshift(...pieces);
    else {
      for (const guest of unit.guests) unseated.set(guest.id, reasonFor(unit.guests));
    }
  }

  improve(
    placed.filter((p) => !anchored(p.unit.key)),
    guests,
    apart,
    { stand, sit, seatOf },
  );

  const placements: Placement[] = [];
  const removed: string[] = [];
  for (const guest of all) {
    const seat = seatOf.get(guest.id);
    const old = before.get(guest.id);
    if (!seat) {
      if (old) removed.push(guest.id);
    } else if (!old || old.elementId !== seat.table.id || old.seatIndex !== seat.index) {
      placements.push({ guestId: guest.id, elementId: seat.table.id, seatIndex: seat.index });
    }
  }

  const unmet: Unmet[] = [];
  const touched = new Set([...placements.map((p) => p.guestId), ...unseated.keys()]);
  const report = (ids: string[]) => {
    if (!ids.some((id) => touched.has(id))) return false;
    const spots = new Set(ids.map((id) => seatOf.get(id)?.table.id));
    return ids.length > 1 && spots.size > 1;
  };
  for (const rule of togetherRules) {
    const ids = expandRule(rule, eligible).flat().sort(byText);
    if (report(ids)) unmet.push({ kind: 'together', ruleId: rule.id, guestIds: ids });
  }
  const households = new Map<string, string[]>();
  for (const g of eligible) {
    households.set(g.householdId, [...(households.get(g.householdId) ?? []), g.id]);
  }
  for (const [householdId, ids] of households) {
    if (report(ids)) unmet.push({ kind: 'household', householdId, guestIds: ids });
  }

  return {
    placements,
    removed,
    unseated: [...unseated].map(([guestId, reason]) => ({ guestId, reason })),
    unmet,
  };
}

interface Chairs {
  stand(guestId: string): void;
  sit(guestId: string, table: Table, index: number): void;
  seatOf: Map<string, { table: Table; index: number }>;
}

/**
 * Swaps equally sized families of this run between tables when both end up among more people of
 * their own group. Families that are split or tied by a rule stay where they are.
 */
function improve(
  candidates: { unit: Unit; table: Table }[],
  guests: ReadonlyMap<string, AutoseatGuest>,
  apart: ReadonlyMap<string, Set<string>>,
  chairs: Chairs,
): void {
  const movable = candidates.filter(({ unit }) =>
    unit.guests.every((g) => g.householdId === unit.key),
  );
  const fellows = (unit: Unit, table: Table, leaving?: Unit) => {
    const [first] = unit.guests;
    let value = 0;
    for (const id of table.taken.values()) {
      const other = guests.get(id)!;
      if (other.householdId === unit.key || other.householdId === leaving?.key) continue;
      if (first!.group && other.group === first!.group) value += 10;
      if (first!.side && other.side === first!.side) value += 1;
    }
    return value;
  };
  const conflicts = (unit: Unit, table: Table, leaving: Unit) => {
    const gone = new Set(leaving.guests.map((g) => g.id));
    return unit.guests.some((g) =>
      [...table.taken.values()].some((id) => !gone.has(id) && apart.get(g.id)?.has(id)),
    );
  };
  for (let i = 0; i < movable.length; i += 1) {
    const a = movable[i]!;
    for (let j = i + 1; j < movable.length; j += 1) {
      const b = movable[j]!;
      if (a.table === b.table || a.unit.guests.length !== b.unit.guests.length) continue;
      const [ga, gb] = [a.unit.guests[0]!, b.unit.guests[0]!];
      if (ga.group === gb.group && ga.side === gb.side) continue;
      const gain =
        fellows(a.unit, b.table, b.unit) +
        fellows(b.unit, a.table, a.unit) -
        fellows(a.unit, a.table) -
        fellows(b.unit, b.table);
      if (gain <= 4) continue;
      if (conflicts(a.unit, b.table, b.unit) || conflicts(b.unit, a.table, a.unit)) continue;
      const seatsA = a.unit.guests.map((g) => chairs.seatOf.get(g.id)!.index);
      const seatsB = b.unit.guests.map((g) => chairs.seatOf.get(g.id)!.index);
      [...a.unit.guests, ...b.unit.guests].forEach((g) => chairs.stand(g.id));
      a.unit.guests.forEach((g, k) => chairs.sit(g.id, b.table, seatsB[k]!));
      b.unit.guests.forEach((g, k) => chairs.sit(g.id, a.table, seatsA[k]!));
      [a.table, b.table] = [b.table, a.table];
    }
  }
}

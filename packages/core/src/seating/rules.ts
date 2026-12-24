import { byText, type GuestRef, type Placement, type Rule, type RuleType } from './types.js';

export interface Violation {
  ruleId: string;
  type: RuleType;
  guestIds: string[];
  seats: Placement[];
}

/**
 * The guests of each member of a rule. A guest named on its own leaves the household member of
 * the same rule, so "one person apart from the rest of the family" works.
 */
export function expandRule(rule: Rule, guests: readonly GuestRef[]): string[][] {
  const named = new Set(rule.members.flatMap((m) => ('guestId' in m ? [m.guestId] : [])));
  const known = new Set(guests.map((g) => g.id));
  return rule.members
    .map((member) =>
      'guestId' in member
        ? known.has(member.guestId)
          ? [member.guestId]
          : []
        : guests
            .filter((g) => g.householdId === member.householdId && !named.has(g.id))
            .map((g) => g.id)
            .sort(byText),
    )
    .filter((ids) => ids.length > 0);
}

/** Pairs of guests that must not share a table. */
export function apartPairs(
  rules: readonly Rule[],
  guests: readonly GuestRef[],
): Map<string, Set<string>> {
  const pairs = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    let set = pairs.get(a);
    if (!set) pairs.set(a, (set = new Set()));
    set.add(b);
  };
  for (const rule of rules) {
    if (rule.type !== 'apart') continue;
    const members = expandRule(rule, guests);
    members.forEach((first, i) => {
      for (const second of members.slice(i + 1)) {
        for (const a of first) {
          for (const b of second) {
            if (a === b) continue;
            add(a, b);
            add(b, a);
          }
        }
      }
    });
  }
  return pairs;
}

/**
 * `together` means one table. Unseated guests break nothing; pass declined guests in `ignore`
 * so their marked seats do not count.
 */
export function evaluateRules(
  rules: readonly Rule[],
  guests: readonly GuestRef[],
  placements: readonly Placement[],
  ignore: ReadonlySet<string> = new Set(),
): Violation[] {
  const seatOf = new Map(
    placements.filter((p) => !ignore.has(p.guestId)).map((p) => [p.guestId, p]),
  );
  const violations: Violation[] = [];
  for (const rule of rules) {
    const members = expandRule(rule, guests);
    const broken = new Set<string>();
    if (rule.type === 'together') {
      const seated = members.flat().filter((id) => seatOf.has(id));
      if (new Set(seated.map((id) => seatOf.get(id)!.elementId)).size > 1) {
        seated.forEach((id) => broken.add(id));
      }
    } else {
      // For every table, the members present at it; two or more members break the rule.
      const tables = new Map<string, Map<number, string[]>>();
      members.forEach((ids, member) => {
        for (const id of ids) {
          const seat = seatOf.get(id);
          if (!seat) continue;
          const table = tables.get(seat.elementId) ?? new Map<number, string[]>();
          tables.set(seat.elementId, table);
          table.set(member, [...(table.get(member) ?? []), id]);
        }
      });
      for (const table of tables.values()) {
        if (table.size > 1) [...table.values()].flat().forEach((id) => broken.add(id));
      }
    }
    if (broken.size === 0) continue;
    const guestIds = [...broken].sort(byText);
    violations.push({
      ruleId: rule.id,
      type: rule.type,
      guestIds,
      seats: guestIds.map((id) => seatOf.get(id)!),
    });
  }
  return violations;
}

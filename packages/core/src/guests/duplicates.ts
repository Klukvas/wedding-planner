import type { ImportHousehold } from './import-types.js';
import { nameKey } from './names.js';

export interface ImportDuplicate {
  row: number;
  name: string;
  /** "existing": already on the guest list. "file": named twice in the source. */
  kind: 'existing' | 'file';
}

export function findDuplicates(
  households: readonly ImportHousehold[],
  existing: readonly { firstName: string; lastName: string }[],
): ImportDuplicate[] {
  const known = new Set(existing.map((g) => nameKey(g.firstName, g.lastName)));
  const seen = new Set<string>();
  const found: ImportDuplicate[] = [];
  for (const guest of households.flatMap((h) => h.guests)) {
    const key = nameKey(guest.firstName, guest.lastName);
    const name = `${guest.firstName} ${guest.lastName}`.trim();
    if (known.has(key)) found.push({ row: guest.row, name, kind: 'existing' });
    else if (seen.has(key)) found.push({ row: guest.row, name, kind: 'file' });
    seen.add(key);
  }
  return found;
}

/** Leaves out guests already on the list; a household with nobody left is dropped. */
export function withoutExisting(
  households: readonly ImportHousehold[],
  existing: readonly { firstName: string; lastName: string }[],
): ImportHousehold[] {
  const known = new Set(existing.map((g) => nameKey(g.firstName, g.lastName)));
  return households
    .map((household) => ({
      ...household,
      guests: household.guests.filter((g) => !known.has(nameKey(g.firstName, g.lastName))),
    }))
    .filter((household) => household.guests.length > 0);
}

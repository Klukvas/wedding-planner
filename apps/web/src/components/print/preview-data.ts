import type { FloorPayloadDto, SeatingGuestDto } from '@wp/core/contracts/floor';
import type { TimelineEntryDto } from '@wp/core/contracts/timeline';
import { isTableType, type PersonName } from '@wp/core/floor';
import { compareTables } from '@wp/core/print';

export interface PrintEvent {
  id: string;
  kind: string;
  name: string;
  date: string;
  /** null without a hall or without access to the seating. */
  floor: FloorPayloadDto | null;
  timeline: TimelineEntryDto[];
}

export interface SeatedTable {
  id: string;
  label: string;
  people: (PersonName & { seat: number; guestId: string })[];
}

/** Tables with their guests in the order the documents list them. Declined guests are left out. */
export function seatedTables(floor: FloorPayloadDto): SeatedTable[] {
  const guests = new Map(floor.guests.map((g) => [g.id, g]));
  const tables = new Map<string, SeatedTable>(
    floor.elements
      .filter((e) => isTableType(e.type) && !e.deleted)
      .map((e) => [e.id, { id: e.id, label: e.tableLabel ?? '', people: [] }]),
  );
  for (const { guestId, seat } of floor.assignments) {
    const guest = guests.get(guestId);
    if (!seat || !guest || guest.rsvp === 'declined') continue;
    tables.get(seat.elementId)?.people.push({
      guestId,
      seat: seat.seatIndex,
      firstName: guest.firstName,
      lastName: guest.lastName,
    });
  }
  return [...tables.values()]
    .filter((t) => t.people.length > 0)
    .sort((a, b) => compareTables(a.label, b.label))
    .map((t) => ({ ...t, people: t.people.sort((a, b) => a.seat - b.seat) }));
}

export const attending = (floor: FloorPayloadDto): SeatingGuestDto[] =>
  floor.guests.filter((g) => g.rsvp === 'attending');

/** Guests of the event as the side panel lists them. */
import type { ElementDto, SeatingGuestDto } from '@wp/core/contracts/floor';
import type { SeatAssignmentDto } from '@wp/core/contracts/seating';
import { fullName } from './scene';

export interface GuestGroup {
  householdId: string;
  name: string;
  members: SeatingGuestDto[];
}

// Not the runtime's locale: the server and the browser have to agree.
const fold = (value: string) => value.toLowerCase().replaceAll('’', "'").trim();

export function matchesGuest(guest: SeatingGuestDto, household: string, query: string): boolean {
  const needle = fold(query);
  return needle === '' || fold(`${fullName(guest)} ${household}`).includes(needle);
}

/** Households in the name order of the interface language, each with the members that pass `keep`. */
export function groupGuests(
  guests: Record<string, SeatingGuestDto>,
  households: Record<string, string>,
  keep: (guest: SeatingGuestDto) => boolean,
  locale: string,
  query = '',
): GuestGroup[] {
  const groups = new Map<string, GuestGroup>();
  for (const guest of Object.values(guests)) {
    const name = households[guest.householdId] ?? guest.lastName;
    if (!keep(guest) || !matchesGuest(guest, name, query)) continue;
    const group = groups.get(guest.householdId) ?? {
      householdId: guest.householdId,
      name,
      members: [],
    };
    group.members.push(guest);
    groups.set(guest.householdId, group);
  }
  const collator = new Intl.Collator(locale);
  return [...groups.values()].sort((a, b) => collator.compare(a.name, b.name));
}

export const isUnseated = (
  guest: SeatingGuestDto,
  assignments: Record<string, SeatAssignmentDto>,
): boolean => guest.rsvp !== 'declined' && !assignments[guest.id]?.seat;

export function tableOfGuest(
  guestId: string,
  assignments: Record<string, SeatAssignmentDto>,
  elements: Record<string, ElementDto>,
): { element: ElementDto; seatIndex: number } | null {
  const seat = assignments[guestId]?.seat;
  const element = seat && elements[seat.elementId];
  return seat && element ? { element, seatIndex: seat.seatIndex } : null;
}

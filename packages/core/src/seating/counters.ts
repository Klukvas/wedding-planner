export interface CounterInput {
  elements: readonly { seatCount: number; deleted?: boolean }[];
  guests: readonly { id: string; rsvp: 'pending' | 'attending' | 'declined' }[];
  assignments: readonly {
    guestId: string;
    seat: object | null;
    displacedFrom: object | null;
  }[];
}

export interface SeatingCounters {
  seats: number;
  free: number;
  /** Guests expected to come (or not answered) without a seat. */
  unseated: number;
  /** Seats still held by guests who declined: the "release" counter. */
  declinedSeated: number;
  /** Size of the "lost their seat" list. */
  displaced: number;
}

export function seatingCounters({ elements, guests, assignments }: CounterInput): SeatingCounters {
  const declined = new Set(guests.filter((g) => g.rsvp === 'declined').map((g) => g.id));
  const seated = new Set(assignments.filter((a) => a.seat).map((a) => a.guestId));
  const seats = elements.reduce((sum, e) => sum + (e.deleted ? 0 : e.seatCount), 0);
  return {
    seats,
    free: seats - seated.size,
    unseated: guests.filter((g) => !declined.has(g.id) && !seated.has(g.id)).length,
    declinedSeated: [...seated].filter((id) => declined.has(id)).length,
    displaced: assignments.filter((a) => a.displacedFrom && !a.seat).length,
  };
}

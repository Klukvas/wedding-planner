export interface SeatRef {
  elementId: string;
  seatIndex: number;
}

export interface Placement extends SeatRef {
  guestId: string;
}

export interface GuestRef {
  id: string;
  householdId: string;
}

export type RuleType = 'apart' | 'together';

export type RuleMember = { guestId: string } | { householdId: string };

export interface Rule {
  id: string;
  type: RuleType;
  members: readonly RuleMember[];
}

export const seatKey = (seat: SeatRef): string => `${seat.elementId}:${seat.seatIndex}`;

export const sameSeat = (a: SeatRef | null, b: SeatRef | null): boolean =>
  a === null || b === null ? a === b : a.elementId === b.elementId && a.seatIndex === b.seatIndex;

/** Code-unit order: the same result in every runtime, unlike locale collation. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

import { type SeatRef } from './types.js';

/** A guest's seat before and after an applied batch. */
export interface SeatChange {
  guestId: string;
  from: SeatRef | null;
  to: SeatRef | null;
}

/** One operation of the seating batch: move the guest from `expect` to `to`. */
export interface SeatOp {
  guestId: string;
  expect: SeatRef | null;
  to: SeatRef | null;
}

export const toSeatChanges = (ops: readonly SeatOp[]): SeatChange[] =>
  ops.map(({ guestId, expect, to }) => ({ guestId, from: expect, to }));

/** The batch that undoes applied changes; it is rejected if somebody moved a guest since. */
export const invertSeatChanges = (changes: readonly SeatChange[]): SeatOp[] =>
  changes.map(({ guestId, from, to }) => ({ guestId, expect: to, to: from }));

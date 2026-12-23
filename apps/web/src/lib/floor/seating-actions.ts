/** Seating guests: which chairs they get, who makes room. Each call is one undo step. */
import type { ElementDto } from '@wp/core/contracts/floor';
import { isTableType, seatsOf } from '@wp/core/floor';
import { pickSeats, type SeatRef } from '@wp/core/seating';
import { seatsOfAssignments, type FloorEngine, type EngineState } from './engine';

export interface Target {
  elementId: string;
  /** Absent: any free chair of the table. */
  seatIndex?: number;
}

export type PlaceResult =
  | { ok: true; seated: number; displaced: string[] }
  | { ok: false; reason: 'no_room'; free: number; needed: number }
  | { ok: false; reason: 'read_only' | 'locked_table' | 'gone' };

export const isReadOnlyTable = (state: EngineState, elementId: string): boolean =>
  state.limits.readOnlyElementIds.includes(elementId);

export function freeSeats(state: EngineState, element: ElementDto): number {
  const taken = Object.values(state.assignments).filter(
    (a) => a.seat?.elementId === element.id,
  ).length;
  return Math.max(0, element.seatCount - taken);
}

export function guestAt(state: EngineState, seat: SeatRef): string | null {
  const found = Object.values(state.assignments).find(
    (a) => a.seat?.elementId === seat.elementId && a.seat.seatIndex === seat.seatIndex,
  );
  return found?.guestId ?? null;
}

/**
 * Puts guests on a chair or a table. One guest dropped on a taken chair changes places with its
 * occupant, or sends them back to the list when the guest had no chair. A group sits on free
 * chairs close to each other and to relatives already there.
 */
export function placeGuests(
  engine: FloorEngine,
  guestIds: readonly string[],
  target: Target,
): PlaceResult {
  const state = engine.state;
  if (!state.canWrite) return { ok: false, reason: 'read_only' };
  const element = state.elements[target.elementId];
  if (!element || !isTableType(element.type)) return { ok: false, reason: 'gone' };
  if (isReadOnlyTable(state, element.id)) return { ok: false, reason: 'locked_table' };
  const seats = seatsOfAssignments(state.assignments);

  const single = guestIds.length === 1 ? guestIds[0]! : null;
  if (single && target.seatIndex !== undefined) {
    const seat = { elementId: element.id, seatIndex: target.seatIndex };
    if (target.seatIndex >= element.seatCount) return { ok: false, reason: 'gone' };
    const occupant = guestAt(state, seat);
    if (occupant === single) return { ok: true, seated: 0, displaced: [] };
    const from = seats[single];
    engine.change((doc) => {
      doc.seats[single] = seat;
      if (!occupant) return;
      if (from) doc.seats[occupant] = from;
      else delete doc.seats[occupant];
    });
    return { ok: true, seated: 1, displaced: occupant && !from ? [occupant] : [] };
  }

  const moving = guestIds.filter((id) => seats[id]?.elementId !== element.id);
  if (moving.length === 0) return { ok: true, seated: 0, displaced: [] };
  const positions = seatsOf(element);
  const occupied = new Set(
    Object.values(seats)
      .filter((s) => s.elementId === element.id)
      .map((s) => s.seatIndex),
  );
  const household = new Set(moving.map((id) => state.guests[id]?.householdId));
  const near = positions.filter((position) => {
    const id = guestAt(state, { elementId: element.id, seatIndex: position.index });
    return id !== null && household.has(state.guests[id]?.householdId);
  });
  const indexes = pickSeats(positions, occupied, moving.length, near);
  if (!indexes) {
    return {
      ok: false,
      reason: 'no_room',
      free: element.seatCount - occupied.size,
      needed: moving.length,
    };
  }
  engine.change((doc) => {
    moving.forEach((id, i) => {
      doc.seats[id] = { elementId: element.id, seatIndex: indexes[i]! };
    });
  });
  return { ok: true, seated: moving.length, displaced: [] };
}

export function unseat(engine: FloorEngine, guestIds: readonly string[]): void {
  engine.change((doc) => {
    for (const id of guestIds) delete doc.seats[id];
  });
}

/** What each element shows: who sits where, which rules are broken. Pure data for drawing. */
import type { ElementDto, PlanDto, SeatingGuestDto } from '@wp/core/contracts/floor';
import type { RuleDto, SeatAssignmentDto } from '@wp/core/contracts/seating';
import {
  boundsOf,
  findCollisions,
  isTableType,
  outOfHall,
  unionBox,
  type Box,
  type HallSize,
} from '@wp/core/floor';
import { evaluateRules, type Placement, type Violation } from '@wp/core/seating';
import { hallShapeOf } from './hall-outline';

export interface Occupant {
  guestId: string;
  firstName: string;
  lastName: string;
  declined: boolean;
  /** Proposed by autoseat and not yet applied. */
  proposed: boolean;
  broken: boolean;
}

export type Occupancy = ReadonlyMap<string, ReadonlyMap<number, Occupant>>;

export function placementsOf(assignments: Record<string, SeatAssignmentDto>): Placement[] {
  return Object.values(assignments).flatMap((a) =>
    a.seat ? [{ guestId: a.guestId, ...a.seat }] : [],
  );
}

export function violationsOf(
  rules: Record<string, RuleDto>,
  guests: Record<string, SeatingGuestDto>,
  assignments: Record<string, SeatAssignmentDto>,
): Violation[] {
  const list = Object.values(guests);
  return evaluateRules(
    Object.values(rules),
    list,
    placementsOf(assignments),
    new Set(list.filter((g) => g.rsvp === 'declined').map((g) => g.id)),
  );
}

export function occupancyOf(input: {
  guests: Record<string, SeatingGuestDto>;
  assignments: Record<string, SeatAssignmentDto>;
  violations?: readonly Violation[];
  /** Guests whose seat in `assignments` is only proposed. */
  proposed?: ReadonlySet<string>;
}): Map<string, Map<number, Occupant>> {
  const broken = new Set((input.violations ?? []).flatMap((v) => v.guestIds));
  const tables = new Map<string, Map<number, Occupant>>();
  for (const { guestId, seat } of Object.values(input.assignments)) {
    const guest = input.guests[guestId];
    if (!seat || !guest) continue;
    let table = tables.get(seat.elementId);
    if (!table) tables.set(seat.elementId, (table = new Map()));
    table.set(seat.seatIndex, {
      guestId,
      firstName: guest.firstName,
      lastName: guest.lastName,
      declined: guest.rsvp === 'declined',
      proposed: input.proposed?.has(guestId) ?? false,
      broken: broken.has(guestId),
    });
  }
  return tables;
}

/** Names for one table: the last name only when two people there share the first. */
export function namesFor(seats: ReadonlyMap<number, Occupant>) {
  const seen = new Map<string, number>();
  for (const o of seats.values()) seen.set(o.firstName, (seen.get(o.firstName) ?? 0) + 1);
  return new Map(
    [...seats].map(([index, o]) => [
      index,
      { firstName: o.firstName, lastName: seen.get(o.firstName)! > 1 ? o.lastName : '' },
    ]),
  );
}

export const fullName = (guest: { firstName: string; lastName: string }) =>
  `${guest.firstName} ${guest.lastName}`.trim();

/** Fixtures lie under tables, the dance floor under everything. */
const LAYER: Partial<Record<ElementDto['type'], number>> = {
  dance_floor: 0,
  stage: 1,
  bar: 2,
  column: 3,
  label: 5,
};

/** The hall, annexes included, together with anything that sticks out of it: what "fit" shows. */
export const contentBox = (plan: HallSize, elements: Record<string, ElementDto>): Box =>
  Object.values(elements)
    .map((e) => boundsOf(e))
    .reduce(unionBox, hallShapeOf(plan).box);

export function drawOrder(elements: Record<string, ElementDto>): ElementDto[] {
  return Object.values(elements).sort(
    (a, b) =>
      (LAYER[a.type] ?? 4) - (LAYER[b.type] ?? 4) || a.zIndex - b.zIndex || (a.id < b.id ? -1 : 1),
  );
}

/** Tables in the order people count them. */
export function tablesByNumber(elements: Record<string, ElementDto>, locale: string): ElementDto[] {
  return Object.values(elements)
    .filter((e) => isTableType(e.type))
    .sort(
      (a, b) =>
        (Number(a.tableLabel) || 1e9) - (Number(b.tableLabel) || 1e9) ||
        (a.tableLabel ?? '').localeCompare(b.tableLabel ?? '', locale) ||
        a.y - b.y ||
        a.x - b.x,
    );
}

export type Problems = ReadonlyMap<string, 'out' | 'overlap'>;

const found = new WeakMap<object, { plan: PlanDto; problems: Problems }>();

/**
 * Elements crossing the walls or each other. The check costs several milliseconds on a full
 * hall, so it runs once per state of the plan, never per frame.
 */
export function problemsOf(plan: PlanDto, elements: Record<string, ElementDto>): Problems {
  const cached = found.get(elements);
  if (cached && cached.plan === plan) return cached.problems;
  const list = Object.values(elements);
  const problems = new Map<string, 'out' | 'overlap'>();
  const solid = list.filter((e) => e.type !== 'dance_floor' && e.type !== 'label');
  for (const collision of findCollisions(solid)) {
    if (collision.kind !== 'overlap') continue;
    problems.set(collision.a, 'overlap').set(collision.b, 'overlap');
  }
  for (const element of list) {
    if (outOfHall(element, plan).length > 0) problems.set(element.id, 'out');
  }
  found.set(elements, { plan, problems });
  return problems;
}

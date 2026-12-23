/** The undoable part of a plan: elements and who sits where, and the difference of two states. */
import type { ElementDto } from '@wp/core/contracts/floor';
import { sameSeat, type SeatOp, type SeatRef } from '@wp/core/seating';

export interface Doc {
  elements: Record<string, ElementDto>;
  /** Only seated guests; anybody else is absent. */
  seats: Record<string, SeatRef>;
}

export const ELEMENT_FIELDS = [
  'type',
  'x',
  'y',
  'rotation',
  'w',
  'h',
  'shapeParams',
  'seatCount',
  'tableLabel',
  'text',
  'locked',
  'zIndex',
] as const;
export type ElementField = (typeof ELEMENT_FIELDS)[number];
export type ElementChanges = Partial<Pick<ElementDto, ElementField>>;

export type Command =
  | { kind: 'add'; element: ElementDto }
  | { kind: 'remove'; id: string }
  | { kind: 'update'; id: string; changes: ElementChanges }
  | { kind: 'seats'; ops: SeatOp[] };

const same = (a: unknown, b: unknown): boolean =>
  a === b || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));

export function changesBetween(before: ElementDto, after: ElementDto): ElementChanges {
  const changes: Record<string, unknown> = {};
  for (const key of ELEMENT_FIELDS) {
    if (!same(before[key], after[key])) changes[key] = after[key];
  }
  return changes as ElementChanges;
}

/** What has to happen to turn `before` into `after`. Removals come last, so seats move first. */
export function diffDoc(before: Doc, after: Doc): Command[] {
  const commands: Command[] = [];
  const removed: Command[] = [];
  for (const [id, element] of Object.entries(after.elements)) {
    const old = before.elements[id];
    if (!old) commands.push({ kind: 'add', element });
    else if (old !== element) {
      const changes = changesBetween(old, element);
      if (Object.keys(changes).length > 0) commands.push({ kind: 'update', id, changes });
    }
  }
  for (const id of Object.keys(before.elements)) {
    if (!after.elements[id]) removed.push({ kind: 'remove', id });
  }
  const ops: SeatOp[] = [];
  for (const guestId of new Set([...Object.keys(before.seats), ...Object.keys(after.seats)])) {
    const expect = before.seats[guestId] ?? null;
    const to = after.seats[guestId] ?? null;
    if (!sameSeat(expect, to)) ops.push({ guestId, expect, to });
  }
  if (ops.length > 0) commands.push({ kind: 'seats', ops });
  return [...commands, ...removed];
}

/** Only position and angle: such changes of several elements travel as one bulk move. */
export const isMove = (changes: ElementChanges): boolean =>
  Object.keys(changes).every((key) => key === 'x' || key === 'y' || key === 'rotation');

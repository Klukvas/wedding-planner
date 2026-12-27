/**
 * The editable part of a plan and what one edit does to it: a list of single values, each with
 * the value it was based on. Sending, merging, refusing and undo all work on these.
 */
import type { ElementDto } from '@wp/core/contracts/floor';
import { DEFAULT_PARAMS, type HallPart, type ShapeParams } from '@wp/core/floor';
import { sameSeat, type SeatRef } from '@wp/core/seating';

export const HALL_FIELDS = ['widthCm', 'heightCm', 'gridCm', 'parts'] as const;
export type HallField = (typeof HALL_FIELDS)[number];
export interface Hall {
  widthCm: number;
  heightCm: number;
  gridCm: number;
  /** The whole list is one value: two people shaping the hall at once conflict. */
  parts: readonly HallPart[];
}

export interface Doc {
  /** Size of the hall and the grid step. */
  hall: Hall;
  elements: Record<string, ElementDto>;
  /** Only seated guests; anybody else is absent. */
  seats: Record<string, SeatRef>;
}

export const PLAIN = [
  'rotation',
  'w',
  'h',
  'seatCount',
  'tableLabel',
  'text',
  'locked',
  'zIndex',
] as const;

/**
 * What can be changed on an element independently of the rest. A position is one value, so that
 * two halves of two moves never put a table where nobody did; a change of shape brings its
 * parameters with it.
 */
export type Prop = (typeof PLAIN)[number] | 'position' | 'type' | `param:${string}`;

export type Change =
  | { kind: 'exists'; id: string; before: boolean; after: boolean; element: ElementDto }
  | { kind: 'element'; id: string; prop: Prop; before: unknown; after: unknown }
  | { kind: 'seat'; id: string; before: SeatRef | null; after: SeatRef | null }
  | { [F in HallField]: { kind: 'hall'; id: F; before: Hall[F]; after: Hall[F] } }[HallField];

/** A change somebody made, on its way to the server and in the undo history. */
export type Write = Change & {
  /** The action it belongs to. */
  intent: number;
  /** Never applied: it is neither sent nor shown, and the person has been told. */
  refused?: boolean;
  /** Somebody else has had a say since: no longer ours to undo. */
  stale?: boolean;
  /** The history writes an undo or redo replays. */
  replay?: { direction: 'undo' | 'redo'; of: Write[] };
};

/** One action of the person as it was made, for a page that has to send it again later. */
export interface UnsentAction {
  intent: number;
  /** An autoseat proposal is refused if the plan has changed at all since it was made. */
  expectedRevision?: number;
  writes: Change[];
}

/** Equal as data; the server may hand back an object with its keys in another order. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

const paramsOf = (element: ElementDto): Record<string, unknown> => ({
  ...DEFAULT_PARAMS[element.type],
  ...element.shapeParams,
});

export function valueOf(element: ElementDto, prop: Prop): unknown {
  if (prop === 'position') return { x: element.x, y: element.y };
  if (prop === 'type') return { type: element.type, shapeParams: element.shapeParams };
  if (prop.startsWith('param:')) return paramsOf(element)[prop.slice(6)] ?? null;
  return element[prop as (typeof PLAIN)[number]];
}

export function withValue(element: ElementDto, prop: Prop, value: unknown): ElementDto {
  if (prop === 'position' || prop === 'type') return { ...element, ...(value as object) };
  if (prop.startsWith('param:')) {
    const shapeParams = { ...element.shapeParams, [prop.slice(6)]: value } as ShapeParams;
    return { ...element, shapeParams };
  }
  return { ...element, [prop]: value };
}

/** The properties in which two states of one element differ. */
export function propsBetween(before: ElementDto, after: ElementDto): Prop[] {
  const props: Prop[] = [];
  if (before.x !== after.x || before.y !== after.y) props.push('position');
  if (before.type !== after.type) props.push('type');
  else {
    const keys = Object.keys({ ...paramsOf(before), ...paramsOf(after) });
    for (const key of keys) {
      const prop: Prop = `param:${key}`;
      if (!sameValue(valueOf(before, prop), valueOf(after, prop))) props.push(prop);
    }
  }
  for (const prop of PLAIN) if (before[prop] !== after[prop]) props.push(prop);
  return props;
}

/** Properties that a locked element keeps. */
export const isGeometry = (prop: Prop): boolean =>
  !['tableLabel', 'text', 'locked', 'zIndex'].includes(prop);

/** Only the hall values a partial plan names. */
export function pickHall(source: Partial<Hall>): Partial<Hall> {
  return Object.fromEntries(
    HALL_FIELDS.flatMap((field) => (source[field] === undefined ? [] : [[field, source[field]]])),
  ) as Partial<Hall>;
}

const hallChange = <F extends HallField>(id: F, before: Doc, after: Doc): Change =>
  ({ kind: 'hall', id, before: before.hall[id], after: after.hall[id] }) as Change;

/** What has to happen to turn `before` into `after`. Removals come last, so seats move first. */
export function diffDoc(before: Doc, after: Doc): Change[] {
  const changes: Change[] = [];
  for (const id of HALL_FIELDS) {
    if (!sameValue(before.hall[id], after.hall[id])) changes.push(hallChange(id, before, after));
  }
  for (const [id, element] of Object.entries(after.elements)) {
    const old = before.elements[id];
    if (!old) changes.push({ kind: 'exists', id, before: false, after: true, element });
    else if (old !== element) {
      for (const prop of propsBetween(old, element)) {
        changes.push({
          kind: 'element',
          id,
          prop,
          before: valueOf(old, prop),
          after: valueOf(element, prop),
        });
      }
    }
  }
  for (const id of new Set([...Object.keys(before.seats), ...Object.keys(after.seats)])) {
    const from = before.seats[id] ?? null;
    const to = after.seats[id] ?? null;
    if (!sameSeat(from, to)) changes.push({ kind: 'seat', id, before: from, after: to });
  }
  for (const [id, element] of Object.entries(before.elements)) {
    if (!after.elements[id]) {
      changes.push({ kind: 'exists', id, before: true, after: false, element });
    }
  }
  return changes;
}

export const keyOf = (change: Change): string =>
  `${change.kind}:${change.id}${change.kind === 'element' ? `:${change.prop}` : ''}`;

export const sameAs = (change: Change, a: unknown, b: unknown): boolean =>
  change.kind === 'seat' ? sameSeat(a as SeatRef | null, b as SeatRef | null) : sameValue(a, b);

/** Several writes of one value as one: from what the first saw to what the last wanted. */
export function composite(writes: readonly Write[]): { write: Write; all: Write[] }[] {
  const byKey = new Map<string, Write[]>();
  for (const write of writes) {
    const list = byKey.get(keyOf(write));
    if (list) list.push(write);
    else byKey.set(keyOf(write), [write]);
  }
  return [...byKey.values()].map((all) => {
    const last = all[all.length - 1]!;
    return { write: { ...last, before: all[0]!.before } as Write, all };
  });
}

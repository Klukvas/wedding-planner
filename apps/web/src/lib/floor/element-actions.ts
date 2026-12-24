/** Editing elements: each function is one undo step through the engine. */
import type { ElementDto } from '@wp/core/contracts/floor';
import {
  alignElements,
  DEFAULT_PARAMS,
  DEFAULT_SIZE,
  defaultSeats,
  distributeElements,
  isTableType,
  maxSeats,
  minSize,
  normalizeAngle,
  resizedSeatCount,
  type Alignment,
  type ElementType,
  type Point,
  type ShapeParams,
} from '@wp/core/floor';
import type { ElementDraft } from './adapter';
import { countTables, newElementId, type EngineState, type FloorEngine } from './engine';

const COPY_OFFSET_CM = 40;
const round = (value: number) => Math.round(value * 100) / 100;

/** How many more tables the plan of the wedding takes. */
export function tableRoom(state: EngineState): number {
  const { maxTables } = state.limits;
  if (maxTables === null) return Infinity;
  return Math.max(0, maxTables - state.otherTables - countTables(state.elements));
}

export function nextTableLabel(elements: Record<string, ElementDto>): string {
  const numbers = Object.values(elements)
    .filter((e) => isTableType(e.type))
    .map((e) => Number(e.tableLabel))
    .filter(Number.isInteger);
  return String(Math.max(0, ...numbers) + 1);
}

const topIndex = (elements: Record<string, ElementDto>) =>
  Math.max(0, ...Object.values(elements).map((e) => e.zIndex)) + 1;

export function newElement(
  elements: Record<string, ElementDto>,
  type: ElementType,
  at: Point,
  grid: number,
): ElementDto {
  const snap = (value: number) => (grid > 0 ? Math.round(value / grid) * grid : Math.round(value));
  const shape = { type, ...DEFAULT_SIZE[type], shapeParams: { ...DEFAULT_PARAMS[type] } };
  const table = isTableType(type);
  return {
    ...shape,
    id: newElementId(),
    x: snap(at.x),
    y: snap(at.y),
    rotation: 0,
    seatCount: defaultSeats(shape),
    tableLabel: table ? nextTableLabel(elements) : null,
    text: null,
    locked: false,
    zIndex: table ? topIndex(elements) : 0,
    revision: 0,
    deleted: false,
  };
}

/** An element of a ready arrangement with everything a new one needs. */
export function completeElement(body: ElementDraft, zIndex: number): ElementDto {
  const type = body.type;
  const shape = {
    type,
    w: body.w ?? DEFAULT_SIZE[type].w,
    h: body.h ?? DEFAULT_SIZE[type].h,
    shapeParams: { ...DEFAULT_PARAMS[type], ...body.shapeParams },
  };
  return {
    ...shape,
    id: newElementId(),
    x: body.x,
    y: body.y,
    rotation: typeof body.rotation === 'number' ? body.rotation : 0,
    seatCount: body.seatCount ?? defaultSeats(shape),
    tableLabel: body.tableLabel ?? null,
    text: body.text ?? null,
    locked: false,
    zIndex,
    revision: 0,
    deleted: false,
  };
}

/** The new element's id, or null when the free plan's table limit is reached. */
export function addElement(engine: FloorEngine, type: ElementType, at: Point): string | null {
  const state = engine.state;
  if (isTableType(type) && tableRoom(state) < 1) return null;
  const element = newElement(state.elements, type, at, state.plan.gridCm);
  engine.change((doc) => {
    doc.elements[element.id] = element;
  });
  return element.id;
}

/** Copies keep their table number; returns the new ids, or null over the table limit. */
export function copyElements(
  engine: FloorEngine,
  sources: readonly ElementDto[],
  offset: number = COPY_OFFSET_CM,
): string[] | null {
  const state = engine.state;
  if (sources.length === 0) return [];
  if (sources.filter((e) => isTableType(e.type)).length > tableRoom(state)) return null;
  const top = topIndex(state.elements);
  const copies = sources.map((source, i) => ({
    ...source,
    id: newElementId(),
    x: round(source.x + offset),
    y: round(source.y + offset),
    locked: false,
    zIndex: isTableType(source.type) ? top + i : source.zIndex,
    revision: 0,
  }));
  engine.change((doc) => {
    for (const copy of copies) doc.elements[copy.id] = copy;
  });
  return copies.map((c) => c.id);
}

const unlocked = (engine: FloorEngine, ids: readonly string[]): ElementDto[] =>
  ids.flatMap((id) => {
    const element = engine.state.elements[id];
    return element && !element.locked ? [element] : [];
  });

/** How many went, and the action to undo them by. */
export function removeElements(
  engine: FloorEngine,
  ids: readonly string[],
): { count: number; intent: number | null } {
  const targets = unlocked(engine, ids);
  const intent = engine.change((doc) => {
    for (const { id } of targets) delete doc.elements[id];
  });
  return { count: targets.length, intent };
}

export function rotateElements(engine: FloorEngine, ids: readonly string[], degrees: number): void {
  const targets = unlocked(engine, ids);
  engine.change(
    (doc) => {
      for (const { id } of targets) {
        const element = doc.elements[id]!;
        element.rotation = normalizeAngle(element.rotation + degrees);
      }
    },
    { merge: `rotate:${ids.join()}` },
  );
}

export function nudge(engine: FloorEngine, ids: readonly string[], dx: number, dy: number): void {
  const targets = unlocked(engine, ids);
  engine.change(
    (doc) => {
      for (const { id } of targets) {
        const element = doc.elements[id]!;
        element.x = round(element.x + dx);
        element.y = round(element.y + dy);
      }
    },
    { merge: `nudge:${ids.join()}` },
  );
}

/** Locks all when any of them is open, otherwise unlocks all. */
export function toggleLock(engine: FloorEngine, ids: readonly string[]): void {
  const lock = ids.some((id) => engine.state.elements[id]?.locked === false);
  engine.change((doc) => {
    for (const id of ids) {
      const element = doc.elements[id];
      if (element) element.locked = lock;
    }
  });
}

function moveTo(engine: FloorEngine, positions: readonly { id: string; x: number; y: number }[]) {
  engine.change((doc) => {
    for (const { id, x, y } of positions) {
      const element = doc.elements[id];
      if (element) Object.assign(element, { x: round(x), y: round(y) });
    }
  });
}

export function align(engine: FloorEngine, ids: readonly string[], mode: Alignment): void {
  moveTo(engine, alignElements(unlocked(engine, ids), mode));
}

export function distribute(
  engine: FloorEngine,
  ids: readonly string[],
  direction: 'horizontal' | 'vertical',
): void {
  moveTo(engine, distributeElements(unlocked(engine, ids), direction));
}

/**
 * Width, height, seats and parameters kept inside what the shape accepts. `seen` is the element
 * with the values the person was typing over, when that took a while.
 */
export function reshape(
  engine: FloorEngine,
  id: string,
  change: Partial<Pick<ElementDto, 'w' | 'h' | 'seatCount'>> & {
    type?: ElementType;
    shapeParams?: ShapeParams;
  },
  { merge, seen }: { merge?: string; seen?: ElementDto } = {},
): void {
  const current = engine.state.elements[id];
  if (!current || current.locked) {
    if (seen) engine.reject(current ?? seen);
    return;
  }
  const type = change.type ?? current.type;
  const typeChanged = type !== current.type;
  const shapeParams = typeChanged
    ? { ...DEFAULT_PARAMS[type] }
    : { ...current.shapeParams, ...change.shapeParams };
  const min = minSize(type, shapeParams);
  let w = change.w ?? current.w;
  let h = change.h ?? current.h;
  if (type === 'round' || type === 'column') {
    const d = typeChanged ? Math.min(current.w, current.h) : (change.w ?? change.h ?? current.w);
    w = h = Math.max(min.w, d);
  } else if (typeChanged && (current.type === 'round' || w < min.w || h < min.h)) {
    ({ w, h } = DEFAULT_SIZE[type]);
  }
  w = Math.min(5000, Math.max(min.w, Math.round(w)));
  h = Math.min(5000, Math.max(min.h, Math.round(h)));
  const shape = { type, w, h, shapeParams };
  const wasDefault = current.seatCount === defaultSeats(current);
  const resized = w !== current.w || h !== current.h;
  const wanted =
    change.seatCount ??
    (resized && wasDefault && !typeChanged
      ? defaultSeats(shape)
      : // The same count the server would choose, so that undo knows it.
        resizedSeatCount(current, shape));
  const seatCount = Math.max(0, Math.min(maxSeats(shape), wanted));
  engine.change(
    (doc) => {
      Object.assign(doc.elements[id]!, { type, w, h, shapeParams, seatCount });
    },
    {
      merge: merge ? `${merge}:${id}` : undefined,
      seen:
        seen &&
        ((doc) => {
          const target = doc.elements[id]!;
          const before = target as unknown as Record<string, unknown>;
          for (const key of ['w', 'h', 'seatCount', 'type'] as const) {
            if (key in change) before[key] = seen[key];
          }
          for (const key of Object.keys(change.shapeParams ?? {}) as (keyof ShapeParams)[]) {
            Object.assign(target.shapeParams, { [key]: seen.shapeParams[key] });
          }
        }),
    },
  );
}

/** `seen` is the element as it was when the person started to type its name. */
export function rename(engine: FloorEngine, seen: ElementDto, value: string): void {
  const table = isTableType(seen.type);
  const text = value.trim().slice(0, table ? 8 : 80) || null;
  const field = table ? 'tableLabel' : 'text';
  if (seen[field] === text) return;
  engine.commitGesture([seen], [{ ...seen, [field]: text }], [field]);
}

/** Table numbers used more than once; they confuse guests looking for their table. */
export function repeatedLabels(elements: Record<string, ElementDto>): string[] {
  const seen = new Map<string, number>();
  for (const e of Object.values(elements)) {
    if (isTableType(e.type) && e.tableLabel) {
      seen.set(e.tableLabel, (seen.get(e.tableLabel) ?? 0) + 1);
    }
  }
  return [...seen].filter(([, n]) => n > 1).map(([label]) => label);
}

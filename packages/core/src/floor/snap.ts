/**
 * Snapping while dragging: edges and centres of neighbours and of the hall, equal gaps in a row
 * or column, the grid as fallback, and distance hints. Build the index once when the drag starts
 * (boxes without chairs) and call `snapMove` every frame.
 */
import type { Box } from './math.js';
import type { HallSize } from './geometry.js';
import { hallShape, wallsOf, type HallShape } from './hall-shape.js';

export type Axis = 'x' | 'y';

export interface SnapItem {
  id: string;
  box: Box;
}

interface Anchor {
  value: number;
  box: Box;
}

export interface SnapIndex {
  items: readonly SnapItem[];
  hall: HallSize;
  shape: HallShape;
  lines: Record<Axis, Anchor[]>;
}

/** A line on which the moved box now coincides with others; `from`/`to` run across it. */
export interface Guide {
  axis: Axis;
  at: number;
  from: number;
  to: number;
}

/** A measured free space along `axis` from `from` to `to`, drawn at `cross` on the other axis. */
export interface Distance {
  axis: Axis;
  from: number;
  to: number;
  cross: number;
  equal: boolean;
}

export interface Snap {
  /** Correction to add to the proposed position. */
  dx: number;
  dy: number;
  guides: Guide[];
  distances: Distance[];
}

const KEYS = {
  x: { min: 'minX', max: 'maxX', crossMin: 'minY', crossMax: 'maxY' },
  y: { min: 'minY', max: 'maxY', crossMin: 'minX', crossMax: 'maxX' },
} as const;

const anchors = (box: Box, axis: Axis): number[] => {
  const k = KEYS[axis];
  return [box[k.min], (box[k.min] + box[k.max]) / 2, box[k.max]];
};

/** Each wall of a shaped hall adds only its own line; a rectangle adds none beyond the room. */
function wallAnchors(shape: HallShape, axis: Axis): Anchor[] {
  if (shape.isRectangle) return [];
  return wallsOf(shape).flatMap(({ from, to }) => {
    const box: Box = {
      minX: Math.min(from.x, to.x),
      minY: Math.min(from.y, to.y),
      maxX: Math.max(from.x, to.x),
      maxY: Math.max(from.y, to.y),
    };
    const across = axis === 'x' ? from.x === to.x : from.y === to.y;
    return across ? [{ value: axis === 'x' ? from.x : from.y, box }] : [];
  });
}

export function createSnapIndex(items: readonly SnapItem[], hall: HallSize): SnapIndex {
  const room: Box = { minX: 0, minY: 0, maxX: hall.widthCm, maxY: hall.heightCm };
  const shape = hallShape(hall);
  const lines = (axis: Axis): Anchor[] =>
    [{ box: room }, ...items]
      .flatMap(({ box }) => anchors(box, axis).map((value) => ({ value, box })))
      .concat(wallAnchors(shape, axis))
      .sort((a, b) => a.value - b.value);
  return { items, hall, shape, lines: { x: lines('x'), y: lines('y') } };
}

function firstAtLeast(list: readonly Anchor[], value: number): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid]!.value < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Boxes sharing the row (for x) or column (for y) with the moved one, split by side. */
function neighbours(items: readonly SnapItem[], box: Box, axis: Axis) {
  const k = KEYS[axis];
  const centre = (box[k.min] + box[k.max]) / 2;
  const row = items
    .map((i) => i.box)
    .filter((b) => b[k.crossMin] < box[k.crossMax] && b[k.crossMax] > box[k.crossMin]);
  const before = row
    .filter((b) => (b[k.min] + b[k.max]) / 2 < centre)
    .sort((a, b) => b[k.max] - a[k.max]);
  const after = row
    .filter((b) => (b[k.min] + b[k.max]) / 2 >= centre)
    .sort((a, b) => a[k.min] - b[k.min]);
  return { before, after };
}

/** Shifts that would make the gap on one side equal to a gap already in the row. */
function gapShifts(items: readonly SnapItem[], box: Box, axis: Axis): number[] {
  const k = KEYS[axis];
  const size = box[k.max] - box[k.min];
  const { before, after } = neighbours(items, box, axis);
  const [left, leftOfLeft] = before;
  const [right, rightOfRight] = after;
  const shifts: number[] = [];
  if (left && right) {
    const free = right[k.min] - left[k.max] - size;
    if (free >= 0) shifts.push(left[k.max] + free / 2 - box[k.min]);
  }
  if (left && leftOfLeft) {
    const gap = left[k.min] - leftOfLeft[k.max];
    if (gap >= 0) shifts.push(left[k.max] + gap - box[k.min]);
  }
  if (right && rightOfRight) {
    const gap = rightOfRight[k.min] - right[k.max];
    if (gap >= 0) shifts.push(right[k.min] - gap - box[k.max]);
  }
  return shifts;
}

function snapAxis(index: SnapIndex, box: Box, axis: Axis, grid: number, threshold: number): number {
  let best: number | null = null;
  const consider = (shift: number) => {
    if (Math.abs(shift) > threshold) return;
    if (best === null || Math.abs(shift) < Math.abs(best)) best = shift;
  };
  const list = index.lines[axis];
  const own = anchors(box, axis);
  // Centre first: on a tie the centre alignment wins.
  for (const value of [own[1]!, own[0]!, own[2]!]) {
    for (let i = firstAtLeast(list, value - threshold); i < list.length; i += 1) {
      const anchor = list[i]!;
      if (anchor.value > value + threshold) break;
      consider(anchor.value - value);
    }
  }
  gapShifts(index.items, box, axis).forEach(consider);
  if (best !== null) return best;
  const centre = own[1]!;
  return grid > 0 ? Math.round(centre / grid) * grid - centre : 0;
}

const shifted = (box: Box, dx: number, dy: number): Box => ({
  minX: box.minX + dx,
  minY: box.minY + dy,
  maxX: box.maxX + dx,
  maxY: box.maxY + dy,
});

function guidesFor(index: SnapIndex, box: Box, axis: Axis): Guide[] {
  const k = KEYS[axis];
  const list = index.lines[axis];
  const guides: Guide[] = [];
  for (const value of new Set(anchors(box, axis))) {
    let from = box[k.crossMin];
    let to = box[k.crossMax];
    let hit = false;
    for (let i = firstAtLeast(list, value - 0.5); i < list.length; i += 1) {
      const anchor = list[i]!;
      if (anchor.value > value + 0.5) break;
      hit = true;
      from = Math.min(from, anchor.box[k.crossMin]);
      to = Math.max(to, anchor.box[k.crossMax]);
    }
    if (hit) guides.push({ axis, at: value, from, to });
  }
  return guides;
}

/**
 * The nearest walls in front of the box on both sides along `axis`: walls across the axis that
 * overlap the box's cross span. Without one, the bounds of the hall.
 */
function wallsAround(index: SnapIndex, box: Box, axis: Axis): { before: number; after: number } {
  const k = KEYS[axis];
  const { shape } = index;
  if (shape.isRectangle) {
    return { before: 0, after: axis === 'x' ? index.hall.widthCm : index.hall.heightCm };
  }
  let before = shape.box[k.min];
  let after = shape.box[k.max];
  for (const { box: wall, value } of wallAnchors(shape, axis)) {
    if (wall[k.crossMin] >= box[k.crossMax] || wall[k.crossMax] <= box[k.crossMin]) continue;
    if (value <= box[k.min]) before = Math.max(before, value);
    if (value >= box[k.max]) after = Math.min(after, value);
  }
  return { before, after };
}

/** Free space to the nearest neighbour (or wall) on both sides, flagging repeated gaps. */
function distancesFor(index: SnapIndex, box: Box, axis: Axis): Distance[] {
  const k = KEYS[axis];
  const { before, after } = neighbours(index.items, box, axis);
  const cross = (box[k.crossMin] + box[k.crossMax]) / 2;
  const walls = wallsAround(index, box, axis);
  const spans = [
    { from: before[0]?.[k.max] ?? walls.before, to: box[k.min], other: before },
    { from: box[k.max], to: after[0]?.[k.min] ?? walls.after, other: after },
  ];
  const gaps = spans.map((s) => s.to - s.from);
  return spans.flatMap(({ from, to, other }, i) => {
    if (to - from < 0) return [];
    const [first, second] = other;
    const outer =
      first && second
        ? i === 0
          ? first[k.min] - second[k.max]
          : second[k.min] - first[k.max]
        : null;
    const equal =
      Math.abs(gaps[0]! - gaps[1]!) < 0.5 ||
      (outer !== null && Math.abs(outer - (to - from)) < 0.5);
    return [{ axis, from, to, cross, equal }];
  });
}

export interface SnapOptions {
  grid: number;
  /** Capture distance in centimetres; convert from screen pixels by the zoom. */
  threshold?: number;
}

/** `box` is the moved element at the proposed position; its own id must not be in the index. */
export function snapMove(index: SnapIndex, box: Box, options: SnapOptions): Snap {
  const { grid, threshold = 10 } = options;
  const dx = snapAxis(index, box, 'x', grid, threshold);
  const dy = snapAxis(index, box, 'y', grid, threshold);
  const next = shifted(box, dx, dy);
  return {
    dx,
    dy,
    guides: [...guidesFor(index, next, 'x'), ...guidesFor(index, next, 'y')],
    distances: [...distancesFor(index, next, 'x'), ...distancesFor(index, next, 'y')],
  };
}

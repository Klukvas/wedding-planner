/** Bounds, hit boxes, collision hints, hall limits and alignment. Pure functions. */
import { CHAIR_SIZE_CM, type PlacedElement } from './shapes.js';
import { localSeats, partsOf, seatsOf, type Part } from './seats.js';
import {
  boxesOverlap,
  boxOfPoints,
  circleOverlapsPolygon,
  polygonsOverlap,
  rotatePoint,
  round2,
  unionBox,
  type Box,
  type Point,
} from './math.js';
import { boxInHall, hallShape, type HallPart, type HallShape } from './hall-shape.js';

export interface HallSize {
  widthCm: number;
  heightCm: number;
  /** Cut corners and annexes; none means the plain W×H room. */
  parts?: readonly HallPart[];
}

const CHAIR_RADIUS = CHAIR_SIZE_CM / 2;

export function toPlan(element: PlacedElement, local: Point): Point {
  const p = rotatePoint(local, element.rotation);
  return { x: element.x + p.x, y: element.y + p.y };
}

export function toLocal(element: PlacedElement, point: Point): Point {
  return rotatePoint({ x: point.x - element.x, y: point.y - element.y }, -element.rotation);
}

const cornersOf = (element: PlacedElement, part: Part): Point[] =>
  [
    { x: part.x, y: part.y },
    { x: part.x + part.w, y: part.y },
    { x: part.x + part.w, y: part.y + part.h },
    { x: part.x, y: part.y + part.h },
  ].map((p) => toPlan(element, p));

interface Body {
  circle: { centre: Point; radius: number } | null;
  polygons: Point[][];
}

/** The solid part of an element, without chairs. */
function bodyOf(element: PlacedElement): Body {
  if (element.type === 'round') {
    return {
      circle: { centre: { x: element.x, y: element.y }, radius: element.w / 2 },
      polygons: [],
    };
  }
  return { circle: null, polygons: partsOf(element).map((part) => cornersOf(element, part)) };
}

/** Axis-aligned bounds after rotation; chairs are included unless `seats` is false. */
export function boundsOf(element: PlacedElement, options: { seats?: boolean } = {}): Box {
  const body = bodyOf(element);
  let box = body.circle
    ? {
        minX: element.x - body.circle.radius,
        minY: element.y - body.circle.radius,
        maxX: element.x + body.circle.radius,
        maxY: element.y + body.circle.radius,
      }
    : boxOfPoints(body.polygons.flat());
  if (options.seats !== false) {
    for (const seat of seatsOf(element)) {
      box = unionBox(box, {
        minX: seat.x - CHAIR_RADIUS,
        minY: seat.y - CHAIR_RADIUS,
        maxX: seat.x + CHAIR_RADIUS,
        maxY: seat.y + CHAIR_RADIUS,
      });
    }
  }
  return {
    minX: round2(box.minX),
    minY: round2(box.minY),
    maxX: round2(box.maxX),
    maxY: round2(box.maxY),
  };
}

export type Hit = { kind: 'seat'; index: number } | { kind: 'body' };

/** What lies under a plan point. `padding` grows the target for touch input. */
export function hitTest(element: PlacedElement, point: Point, padding = 0): Hit | null {
  const local = toLocal(element, point);
  let nearest: { index: number; distance: number } | null = null;
  for (const seat of localSeats(element)) {
    const distance = Math.hypot(seat.x - local.x, seat.y - local.y);
    if (distance <= CHAIR_RADIUS + padding && (!nearest || distance < nearest.distance)) {
      nearest = { index: seat.index, distance };
    }
  }
  if (nearest) return { kind: 'seat', index: nearest.index };
  // Round tables and columns are drawn as ellipses.
  const inside =
    element.type === 'round' || element.type === 'column'
      ? Math.hypot(local.x / (element.w / 2 + padding), local.y / (element.h / 2 + padding)) <= 1
      : partsOf(element).some(
          (p) =>
            local.x >= p.x - padding &&
            local.x <= p.x + p.w + padding &&
            local.y >= p.y - padding &&
            local.y <= p.y + p.h + padding,
        );
  return inside ? { kind: 'body' } : null;
}

function bodiesOverlap(a: Body, b: Body): boolean {
  if (a.circle && b.circle) {
    const distance = Math.hypot(
      a.circle.centre.x - b.circle.centre.x,
      a.circle.centre.y - b.circle.centre.y,
    );
    return distance < a.circle.radius + b.circle.radius - 1e-6;
  }
  const circle = a.circle ?? b.circle;
  if (circle) {
    const polygons = a.circle ? b.polygons : a.polygons;
    return polygons.some((p) => circleOverlapsPolygon(circle.centre, circle.radius, p));
  }
  return a.polygons.some((p) => b.polygons.some((q) => polygonsOverlap(p, q)));
}

const chairsHit = (chairs: Point[], body: Body, others: Point[]): boolean =>
  chairs.some(
    (chair) =>
      (body.circle !== null &&
        Math.hypot(chair.x - body.circle.centre.x, chair.y - body.circle.centre.y) <
          body.circle.radius + CHAIR_RADIUS - 1e-6) ||
      body.polygons.some((p) => circleOverlapsPolygon(chair, CHAIR_RADIUS, p)) ||
      others.some((o) => Math.hypot(chair.x - o.x, chair.y - o.y) < CHAIR_SIZE_CM - 1e-6),
  );

/**
 * `overlap`: the elements themselves intersect. `tight`: only chairs run into the other element.
 * Captions never collide.
 */
export function collisionBetween(a: PlacedElement, b: PlacedElement): 'overlap' | 'tight' | null {
  if (a.type === 'label' || b.type === 'label') return null;
  if (!boxesOverlap(boundsOf(a), boundsOf(b))) return null;
  const bodyA = bodyOf(a);
  const bodyB = bodyOf(b);
  if (bodiesOverlap(bodyA, bodyB)) return 'overlap';
  const chairsA = seatsOf(a);
  const chairsB = seatsOf(b);
  return chairsHit(chairsA, bodyB, chairsB) || chairsHit(chairsB, bodyA, []) ? 'tight' : null;
}

export interface Collision {
  a: string;
  b: string;
  kind: 'overlap' | 'tight';
}

/** Uniform grid over element bounds, so a drag only tests real neighbours. */
export function createSpatialGrid(items: readonly { id: string; box: Box }[], cellCm = 300) {
  const cells = new Map<string, Set<string>>();
  const boxes = new Map<string, Box>();
  const keys = (box: Box): string[] => {
    const out: string[] = [];
    for (let x = Math.floor(box.minX / cellCm); x <= Math.floor(box.maxX / cellCm); x += 1) {
      for (let y = Math.floor(box.minY / cellCm); y <= Math.floor(box.maxY / cellCm); y += 1) {
        out.push(`${x}:${y}`);
      }
    }
    return out;
  };
  const remove = (id: string) => {
    const box = boxes.get(id);
    if (!box) return;
    for (const key of keys(box)) cells.get(key)?.delete(id);
    boxes.delete(id);
  };
  const set = (id: string, box: Box) => {
    remove(id);
    boxes.set(id, box);
    for (const key of keys(box)) {
      let cell = cells.get(key);
      if (!cell) cells.set(key, (cell = new Set()));
      cell.add(id);
    }
  };
  for (const item of items) set(item.id, item.box);
  return {
    set,
    remove,
    /** Ids whose box overlaps the query box, sorted. */
    query(box: Box): string[] {
      const found = new Set<string>();
      for (const key of keys(box)) {
        for (const id of cells.get(key) ?? []) {
          if (boxesOverlap(box, boxes.get(id)!)) found.add(id);
        }
      }
      return [...found].sort();
    },
  };
}

export function findCollisions(elements: readonly (PlacedElement & { id: string })[]): Collision[] {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const boxes = elements.map((e) => ({ id: e.id, box: boundsOf(e) }));
  const grid = createSpatialGrid(boxes);
  const found: Collision[] = [];
  for (const { id, box } of boxes) {
    for (const other of grid.query(box)) {
      if (other <= id) continue;
      const kind = collisionBetween(byId.get(id)!, byId.get(other)!);
      if (kind) found.push({ a: id, b: other, kind });
    }
  }
  return found;
}

export type HallSide = 'left' | 'top' | 'right' | 'bottom';

/** The last shape built by `outOfHall`, since it runs once per element of the same hall. */
let lastShape: { hall: HallSize; parts: readonly HallPart[] | undefined; shape: HallShape } | null =
  null;

function shapeOf(hall: HallSize): HallShape {
  const last = lastShape;
  if (
    last &&
    last.parts === hall.parts &&
    last.hall.widthCm === hall.widthCm &&
    last.hall.heightCm === hall.heightCm
  ) {
    return last.shape;
  }
  const shape = hallShape(hall);
  lastShape = {
    hall: { widthCm: hall.widthCm, heightCm: hall.heightCm },
    parts: hall.parts,
    shape,
  };
  return shape;
}

/** Which way the biggest piece of outside within the box lies from the box centre. */
function sideOfOutside(shape: HallShape, box: Box): HallSide {
  let best: { area: number; x: number; y: number } | null = null;
  for (const cell of shape.outside) {
    const minX = Math.max(cell.minX, box.minX);
    const maxX = Math.min(cell.maxX, box.maxX);
    const minY = Math.max(cell.minY, box.minY);
    const maxY = Math.min(cell.maxY, box.maxY);
    const area = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
    if (!best || area > best.area) best = { area, x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  }
  const dx = (best?.x ?? box.minX) - (box.minX + box.maxX) / 2;
  const dy = (best?.y ?? box.minY) - (box.minY + box.maxY) / 2;
  if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'top' : 'bottom';
}

/** Walls the element crosses, chairs included; never empty for an element outside the hall. */
export function outOfHall(element: PlacedElement, hall: HallSize): HallSide[] {
  const box = boundsOf(element);
  const shape = hall.parts?.length ? shapeOf(hall) : null;
  if (!shape || shape.isRectangle) {
    const sides: HallSide[] = [];
    if (box.minX < -0.5) sides.push('left');
    if (box.minY < -0.5) sides.push('top');
    if (box.maxX > hall.widthCm + 0.5) sides.push('right');
    if (box.maxY > hall.heightCm + 0.5) sides.push('bottom');
    return sides;
  }
  if (boxInHall(shape, box)) return [];
  const outer = shape.box;
  const sides: HallSide[] = [];
  if (box.minX < outer.minX - 0.5) sides.push('left');
  if (box.minY < outer.minY - 0.5) sides.push('top');
  if (box.maxX > outer.maxX + 0.5) sides.push('right');
  if (box.maxY > outer.maxY + 0.5) sides.push('bottom');
  return sides.length > 0 ? sides : [sideOfOutside(shape, box)];
}

export type Alignment = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';

export interface Position {
  id: string;
  x: number;
  y: number;
}

type Movable = PlacedElement & { id: string };

/** New centres that line the elements up; only moved ones are returned. */
export function alignElements(elements: readonly Movable[], mode: Alignment): Position[] {
  if (elements.length < 2) return [];
  const items = elements.map((e) => ({ e, box: boundsOf(e, { seats: false }) }));
  const axis = mode === 'left' || mode === 'centerX' || mode === 'right' ? 'x' : 'y';
  const [min, max] = axis === 'x' ? (['minX', 'maxX'] as const) : (['minY', 'maxY'] as const);
  const lows = items.map((i) => i.box[min]);
  const highs = items.map((i) => i.box[max]);
  const target =
    mode === 'left' || mode === 'top'
      ? Math.min(...lows)
      : mode === 'right' || mode === 'bottom'
        ? Math.max(...highs)
        : (Math.min(...lows) + Math.max(...highs)) / 2;
  return items.flatMap(({ e, box }) => {
    const anchor =
      mode === 'left' || mode === 'top'
        ? box[min]
        : mode === 'right' || mode === 'bottom'
          ? box[max]
          : (box[min] + box[max]) / 2;
    const delta = round2(target - anchor);
    if (delta === 0) return [];
    return [{ id: e.id, x: e.x + (axis === 'x' ? delta : 0), y: e.y + (axis === 'y' ? delta : 0) }];
  });
}

/** Equal gaps between the first and the last element along one axis. */
export function distributeElements(
  elements: readonly Movable[],
  direction: 'horizontal' | 'vertical',
): Position[] {
  if (elements.length < 3) return [];
  const axis = direction === 'horizontal' ? 'x' : 'y';
  const [min, max] = axis === 'x' ? (['minX', 'maxX'] as const) : (['minY', 'maxY'] as const);
  const items = elements
    .map((e) => ({ e, box: boundsOf(e, { seats: false }) }))
    .sort((a, b) => a.e[axis] - b.e[axis] || a.e.id.localeCompare(b.e.id));
  const sizes = items.reduce((sum, i) => sum + i.box[max] - i.box[min], 0);
  const gap = (items.at(-1)!.box[max] - items[0]!.box[min] - sizes) / (items.length - 1);
  const out: Position[] = [];
  let edge = items[0]!.box[max] + gap;
  for (const { e, box } of items.slice(1, -1)) {
    const delta = round2(edge - box[min]);
    edge += box[max] - box[min] + gap;
    if (delta === 0) continue;
    out.push({
      id: e.id,
      x: e.x + (axis === 'x' ? delta : 0),
      y: e.y + (axis === 'y' ? delta : 0),
    });
  }
  return out;
}

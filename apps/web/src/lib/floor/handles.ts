/** The selection frame of one element and its resize and rotation handles. */
import {
  CHAIR_OFFSET_CM,
  CHAIR_SIZE_CM,
  DEFAULT_PARAMS,
  defaultSeats,
  isTableType,
  maxSeats,
  minSize,
  MAX_ELEMENT_CM,
  normalizeAngle,
  resizedSeatCount,
  toLocal,
  toPlan,
  type Point,
} from '@wp/core/floor';
import type { ElementDto } from '@wp/core/contracts/floor';

export type HandleKind = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate';

export interface Frame {
  /** Half sides of the frame in the element's own axes. */
  halfW: number;
  halfH: number;
}

/** Chairs stick out of the table top by this much; the frame goes around them. */
export const chairReach = (element: Pick<ElementDto, 'type' | 'seatCount'>): number =>
  isTableType(element.type) && element.seatCount > 0 ? CHAIR_OFFSET_CM + CHAIR_SIZE_CM / 2 : 0;

export function frameOf(element: ElementDto): Frame {
  const reach = chairReach(element);
  return { halfW: element.w / 2 + reach, halfH: element.h / 2 + reach };
}

const DIRECTIONS: Record<Exclude<HandleKind, 'rotate'>, [number, number]> = {
  nw: [-1, -1],
  n: [0, -1],
  ne: [1, -1],
  e: [1, 0],
  se: [1, 1],
  s: [0, 1],
  sw: [-1, 1],
  w: [-1, 0],
};

export const RESIZE_HANDLES = Object.keys(DIRECTIONS) as Exclude<HandleKind, 'rotate'>[];

/**
 * Screen pixels of the handles: how far they stand outside the frame, the stem of the turning
 * one and the radius that takes a press. Padded so that no handle's target covers a chair's.
 */
export const handleLayout = (coarse: boolean) =>
  coarse ? { pad: 32, stem: 44, radius: 22 } : { pad: 12, stem: 22, radius: 9 };

/**
 * Handle centres in plan centimetres; `stem` is the distance of the rotation handle and `pad`
 * how far outside the frame they all stand.
 */
export function handlePoints(
  element: ElementDto,
  stem: number,
  pad = 0,
): Record<HandleKind, Point> {
  const frame = frameOf(element);
  const halfW = frame.halfW + pad;
  const halfH = frame.halfH + pad;
  const points = {} as Record<HandleKind, Point>;
  for (const kind of RESIZE_HANDLES) {
    const [dx, dy] = DIRECTIONS[kind];
    points[kind] = toPlan(element, { x: dx * halfW, y: dy * halfH });
  }
  points.rotate = toPlan(element, { x: 0, y: -halfH - stem });
  return points;
}

/** A table keeps its default seat count while its size changes, another count only shrinks. */
function seatsAfter(element: ElementDto, w: number, h: number): number {
  if (!isTableType(element.type)) return 0;
  const next = { type: element.type, w, h, shapeParams: element.shapeParams };
  const wasDefault = element.seatCount === defaultSeats(element);
  return wasDefault
    ? defaultSeats(next)
    : Math.min(resizedSeatCount(element, next), maxSeats(next));
}

/** New size when `handle` is dragged to `point`; the centre stays where it is. */
export function resized(
  element: ElementDto,
  handle: Exclude<HandleKind, 'rotate'>,
  point: Point,
  step: number,
): Pick<ElementDto, 'w' | 'h' | 'seatCount'> {
  const [dx, dy] = DIRECTIONS[handle];
  const local = toLocal(element, point);
  const reach = chairReach(element);
  const min = minSize(element.type, element.shapeParams ?? DEFAULT_PARAMS[element.type]);
  const side = (distance: number, lowest: number) => {
    const raw = 2 * (distance - reach);
    const snapped = step > 0 ? Math.round(raw / step) * step : Math.round(raw);
    return Math.min(MAX_ELEMENT_CM, Math.max(lowest, snapped));
  };
  let w = dx ? side(local.x * dx, min.w) : element.w;
  let h = dy ? side(local.y * dy, min.h) : element.h;
  // Round things stay round: a column is drawn as a circle and must be hit like one.
  if (element.type === 'round' || element.type === 'column') {
    const d = dx && dy ? Math.max(w, h) : dx ? w : h;
    w = h = d;
  }
  return { w, h, seatCount: seatsAfter(element, w, h) };
}

/**
 * The same, for a handle taken at `press` and now held at `now`: only the movement counts, not
 * how far from the frame the handle stands or where in it the pointer is.
 */
export function resizedFrom(
  element: ElementDto,
  handle: Exclude<HandleKind, 'rotate'>,
  press: Point,
  now: Point,
  step: number,
): Pick<ElementDto, 'w' | 'h' | 'seatCount'> {
  const corner = handlePoints(element, 0)[handle];
  const point = { x: corner.x + now.x - press.x, y: corner.y + now.y - press.y };
  return resized(element, handle, point, step);
}

/** Angle of the rotation handle, drawn towards 15° steps unless `free`. */
export function rotationTowards(element: ElementDto, point: Point, free: boolean): number {
  const angle = (Math.atan2(point.y - element.y, point.x - element.x) * 180) / Math.PI + 90;
  if (free) return Math.round(normalizeAngle(angle));
  const right = Math.round(angle / 90) * 90;
  if (Math.abs(angle - right) <= 7) return normalizeAngle(right);
  return normalizeAngle(Math.round(angle / 15) * 15);
}

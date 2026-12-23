/** What lies under a pointer: a chair, a handle of the selected element or an element. */
import type { ElementDto } from '@wp/core/contracts/floor';
import { CHAIR_SIZE_CM, hitTest, seatsOf, type Point } from '@wp/core/floor';
import { handleLayout, handlePoints, RESIZE_HANDLES, type HandleKind } from './handles';
import { toPlanPoint, toScreenPoint, type View } from './view';

/** A chair smaller than this on screen is not drawn well enough to aim at. */
const VISIBLE_SEAT_PX = 5;

/**
 * How far from the centre of a chair, in centimetres, a pointer still means it: a little beyond
 * the chair, more when zoomed out, but never so far that the table top around it is lost.
 */
export const chairReach = (scale: number, coarse: boolean): number =>
  Math.min(coarse ? 40 : 36, Math.max(CHAIR_SIZE_CM / 2, (coarse ? 22 : 9) / scale));

export interface Under {
  element: ElementDto | null;
  seat: { elementId: string; seatIndex: number } | null;
}

/** `elements` in the order they are drawn; chairs win over table tops of their neighbours. */
export function hitPlan(
  elements: readonly ElementDto[],
  view: View,
  at: Point,
  coarse: boolean,
): Under {
  const point = toPlanPoint(view, at);
  const reach = chairReach(view.scale, coarse);
  const ordered = [...elements].reverse();
  if (CHAIR_SIZE_CM * view.scale >= VISIBLE_SEAT_PX) {
    let best: { element: ElementDto; index: number; distance: number } | null = null;
    for (const element of ordered) {
      if (Math.hypot(element.x - point.x, element.y - point.y) > element.w + element.h + 200) {
        continue;
      }
      for (const seat of seatsOf(element)) {
        const distance = Math.hypot(seat.x - point.x, seat.y - point.y);
        if (distance <= reach && (!best || distance < best.distance)) {
          best = { element, index: seat.index, distance };
        }
      }
    }
    if (best) {
      return { element: best.element, seat: { elementId: best.element.id, seatIndex: best.index } };
    }
  }
  const element = ordered.find((e) => hitTest({ ...e, seatCount: 0 }, point, 4)) ?? null;
  return { element, seat: null };
}

function handleAt(element: ElementDto, view: View, at: Point, coarse: boolean): HandleKind | null {
  const { pad, stem, radius } = handleLayout(coarse);
  const points = handlePoints(element, stem / view.scale, pad / view.scale);
  const found = (['rotate', ...RESIZE_HANDLES] as HandleKind[]).find((kind) => {
    const p = toScreenPoint(view, points[kind]);
    return Math.hypot(at.x - p.x, at.y - p.y) <= radius;
  });
  return found ?? null;
}

/**
 * What a press starts on. A chair comes before a handle: seating is the everyday action, and the
 * handles stand clear of the chairs of their own table.
 */
export function pressTarget(
  elements: readonly ElementDto[],
  view: View,
  at: Point,
  coarse: boolean,
  /** The one element that shows handles. */
  selected: ElementDto | null,
): Under & { handle: HandleKind | null } {
  const found = hitPlan(elements, view, at, coarse);
  const handle = !found.seat && selected ? handleAt(selected, view, at, coarse) : null;
  return handle ? { element: selected, seat: null, handle } : { ...found, handle: null };
}

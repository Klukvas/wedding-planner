/**
 * What the buttons around the mini-plan of the hall add, and whether they can add anything.
 * Pure, so the rules are tested without a browser.
 */
import {
  hallShape,
  HALL_LIMITS,
  type HallCorner,
  type HallPart,
  type HallShape,
  type HallSide,
  type HallSize,
} from '@wp/core/floor';

export const PLACES = ['start', 'middle', 'end'] as const;
export type Place = (typeof PLACES)[number];

export type SpotId = `corner:${HallCorner}` | `${HallSide}:${Place}`;

/** Why a button can add nothing, so its label can say so instead of offering the action. */
export type SpotBlock =
  'parts' | 'annexes' | 'cornerCut' | 'cornerNoRoom' | 'wallNoRoom' | 'wallTaken';

/** What a button adds, or why it cannot add anything. */
type SpotOffer = { part: HallPart; blocked: null } | { part: null; blocked: SpotBlock };

export type Spot =
  | ({ id: SpotId; kind: 'corner'; corner: HallCorner } & SpotOffer)
  | ({ id: SpotId; kind: 'wall'; side: HallSide; place: Place } & SpotOffer);

/** Defaults of a click (council U3): small enough to fit most halls, clamped before saving. */
export const SPOT_DEFAULTS = {
  cut: 300,
  cutShare: 0.25,
  annexLength: 400,
  annexLengthShare: 0.4,
  annexDepth: 300,
  annexDepthShare: 0.2,
} as const;

/** Clockwise from the top left corner; Home and End go to the first and the last button. */
const ORDER: readonly ({ corner: HallCorner } | { side: HallSide })[] = [
  { corner: 'nw' },
  { side: 'top' },
  { corner: 'ne' },
  { side: 'right' },
  { corner: 'se' },
  { side: 'bottom' },
  { corner: 'sw' },
  { side: 'left' },
];

export type PartFit =
  | { status: 'fits'; part: HallPart }
  | { status: 'clamped'; part: HallPart }
  | { status: 'dropped' };

/** How the stored part at `index` ends up in the hall after normalization. */
export function fitOf(shape: HallShape, parts: readonly HallPart[], index: number): PartFit {
  if (shape.dropped.includes(index)) return { status: 'dropped' };
  const before = shape.dropped.filter((d) => d < index).length;
  const part = shape.parts[index - before];
  const stored = parts[index];
  if (!part || !stored) return { status: 'dropped' };
  const same = (Object.keys(stored) as (keyof HallPart)[]).every(
    (key) => stored[key] === part[key],
  );
  return { status: same ? 'fits' : 'clamped', part };
}

/** The part a wall can take, from its start to its end: what no cut takes. */
export function freeStretch(shape: HallShape, hall: HallSize, side: HallSide): [number, number] {
  const cut = (corner: HallCorner) => {
    const found = shape.parts.find((p) => p.kind === 'cut' && p.corner === corner);
    return found?.kind === 'cut' ? found : { w: 0, h: 0 };
  };
  const { widthCm: W, heightCm: H } = hall;
  switch (side) {
    case 'top':
      return [cut('nw').w, W - cut('ne').w];
    case 'right':
      return [cut('ne').h, H - cut('se').h];
    case 'bottom':
      return [cut('sw').w, W - cut('se').w];
    case 'left':
      return [cut('nw').h, H - cut('sw').h];
  }
}

/** The new part as it will stand in the hall, or null when it would not fit at all. */
function fitted(hall: HallSize, parts: readonly HallPart[], part: HallPart): HallPart | null {
  const next = [...parts, part];
  const fit = fitOf(hallShape({ ...hall, parts: next }), next, parts.length);
  return fit.status === 'dropped' ? null : fit.part;
}

const offer = (part: HallPart | null, blocked: SpotBlock): SpotOffer =>
  part ? { part, blocked: null } : { part: null, blocked };

function cornerPart(hall: HallSize, parts: readonly HallPart[], corner: HallCorner): SpotOffer {
  if (parts.some((p) => p.kind === 'cut' && p.corner === corner)) {
    return { part: null, blocked: 'cornerCut' };
  }
  const shorter = Math.min(hall.widthCm, hall.heightCm);
  const size = Math.min(SPOT_DEFAULTS.cut, Math.floor(shorter * SPOT_DEFAULTS.cutShare));
  return offer(fitted(hall, parts, { kind: 'cut', corner, w: size, h: size }), 'cornerNoRoom');
}

function wallPart(
  hall: HallSize,
  shape: HallShape,
  parts: readonly HallPart[],
  side: HallSide,
  place: Place,
): SpotOffer {
  const annexes = parts.filter((p) => p.kind === 'annex').length;
  if (annexes >= HALL_LIMITS.maxAnnexes) return { part: null, blocked: 'annexes' };
  const [low, high] = freeStretch(shape, hall, side);
  const free = high - low;
  if (free < HALL_LIMITS.minAnnexLength) return { part: null, blocked: 'wallNoRoom' };
  const length = Math.max(
    HALL_LIMITS.minAnnexLength,
    Math.min(SPOT_DEFAULTS.annexLength, Math.floor(free * SPOT_DEFAULTS.annexLengthShare)),
  );
  const across = side === 'top' || side === 'bottom' ? hall.heightCm : hall.widthCm;
  const depth = Math.max(
    HALL_LIMITS.minAnnexDepth,
    Math.min(SPOT_DEFAULTS.annexDepth, Math.floor(across * SPOT_DEFAULTS.annexDepthShare)),
  );
  const offset =
    place === 'start'
      ? low
      : place === 'end'
        ? high - length
        : low + Math.floor((free - length) / 2);
  const taken = shape.parts.some(
    (p) =>
      p.kind === 'annex' &&
      p.side === side &&
      offset < p.offset + p.length &&
      p.offset < offset + length,
  );
  if (taken) return { part: null, blocked: 'wallTaken' };
  return offer(fitted(hall, parts, { kind: 'annex', side, offset, length, depth }), 'wallNoRoom');
}

/** Every button around the plan, clockwise; `part` is null where it can add nothing. */
export function spotsOf(hall: HallSize, shape: HallShape = hallShape(hall)): Spot[] {
  const parts = hall.parts ?? [];
  const full: SpotOffer | null =
    parts.length >= HALL_LIMITS.maxParts ? { part: null, blocked: 'parts' } : null;
  return ORDER.flatMap((item): Spot[] => {
    if ('corner' in item) {
      const { corner } = item;
      const fit = full ?? cornerPart(hall, parts, corner);
      return [{ id: `corner:${corner}`, kind: 'corner', corner, ...fit }];
    }
    const { side } = item;
    // The bottom and left walls run against the clock: their end comes first.
    const places = side === 'bottom' || side === 'left' ? [...PLACES].reverse() : PLACES;
    return places.map((place) => ({
      id: `${side}:${place}` as const,
      kind: 'wall' as const,
      side,
      place,
      ...(full ?? wallPart(hall, shape, parts, side, place)),
    }));
  });
}

/** Which limit keeps buttons from adding, if any. */
export function limitOf(parts: readonly HallPart[]): 'parts' | 'annexes' | null {
  if (parts.length >= HALL_LIMITS.maxParts) return 'parts';
  const annexes = parts.filter((p) => p.kind === 'annex').length;
  return annexes >= HALL_LIMITS.maxAnnexes ? 'annexes' : null;
}

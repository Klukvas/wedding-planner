/**
 * The hall the home page draws: real editor geometry from `@wp/core/floor`, plus the moment each
 * part appears. Pure data, so the drawing renders on the server and the tests can pin the scene.
 */
import {
  CHAIR_SIZE_CM,
  hallShape,
  seatsOf,
  wallsOf,
  type HallSize,
  type PlacedElement,
  type Point,
} from '@wp/core/floor';

export const HALL: HallSize = { widthCm: 1600, heightCm: 1100 };

/** Small margins on the sides; the strip under the hall is where the family waits. */
export const VIEW = { x: -60, y: -60, width: 1720, height: 1380 } as const;

/** Smaller than the chair's footprint, as in the editor, so neighbours stay apart. */
export const CHAIR_RADIUS = CHAIR_SIZE_CM / 2 - 5;

export interface Chair extends Point {
  index: number;
  /** Seated from the start; the family's chairs are free until it arrives. */
  seated: boolean;
  family: boolean;
}

export interface Table {
  id: string;
  label: string;
  element: PlacedElement;
  chairs: Chair[];
}

const fixture = (type: 'stage' | 'dance_floor', x: number, y: number, w: number, h: number) =>
  ({ type, x, y, w, h, rotation: 0, seatCount: 0 }) satisfies PlacedElement;

export const STAGE = fixture('stage', 800, 160, 600, 200);
export const DANCE_FLOOR = fixture('dance_floor', 800, 500, 500, 400);

const round = (x: number, y: number): PlacedElement => ({
  type: 'round',
  x,
  y,
  w: 180,
  h: 180,
  rotation: 0,
  seatCount: 9,
});

/** Seats left empty, and the four the family takes at table 5 (adjacent, facing the strip). */
const PLAN: { label: string; element: PlacedElement; empty: number[]; family?: number[] }[] = [
  {
    label: '1',
    element: { type: 'rect', x: 800, y: 880, w: 200, h: 100, rotation: 0, seatCount: 6 },
    empty: [],
  },
  { label: '2', element: round(260, 340), empty: [5] },
  { label: '3', element: round(260, 800), empty: [4, 5] },
  { label: '4', element: round(1340, 340), empty: [] },
  { label: '5', element: round(1340, 800), empty: [], family: [3, 4, 5, 6] },
];

export const TABLES: Table[] = PLAN.map(({ label, element, empty, family = [] }) => ({
  id: `t${label}`,
  label,
  element,
  chairs: seatsOf(element).map(({ index, x, y }) => ({
    index,
    x,
    y,
    seated: !empty.includes(index) && !family.includes(index),
    family: family.includes(index),
  })),
}));

/** Left to right, the way a person fills a plan; table 5, where the family goes, comes last. */
export const ORDER = ['t2', 't3', 't1', 't4', 't5'] as const;

export const WALLS = wallsOf(hallShape(HALL)).map((wall) => ({
  ...wall,
  length: Math.abs(wall.to.x - wall.from.x) + Math.abs(wall.to.y - wall.from.y),
}));

/** How far the family starts below its chairs, in the strip under the hall. */
export const FAMILY_OFFSET = 270;

const table5 = TABLES.find((t) => t.id === 't5')!;
export const FAMILY_CHAIRS = table5.chairs.filter((c) => c.family);

/**
 * The family's chip hangs under its four dots and travels with them, measured at the chairs
 * (before the offset). Under the table nothing else is written, so it covers no label on the
 * way in. It sits a little left of the dots, so the widest phone chip stays inside the wall.
 */
export const FAMILY_CHIP = {
  x: 1260,
  y: Math.max(...FAMILY_CHAIRS.map((c) => c.y)) + CHAIR_RADIUS + 12,
};

/** The chip at the 100-unit type size it is drawn at, scaled in CSS by `--t / 100`. */
export const CHIP_HEIGHT = 164;
export const chipWidth = (text: string): number => Math.round((textEm(text) + 1.1) * 100);

const table1 = TABLES.find((t) => t.id === 't1')!;
/** Table 1's row facing the dance floor, left to right: the couple sits at its two ends. */
const topRow = table1.chairs.filter((c) => c.y < table1.element.y).sort((a, b) => a.x - b.x);

/** Gap between a chair and the baseline of the name over it. */
const NAME_GAP = 12;

/**
 * Names placed by hand: each of the couple over their chair at the ends of table 1's top row,
 * each family member by their chair. Shown only where names fit (wide windows), as the
 * zoomed-out editor hides them.
 */
export const COUPLE_NAMES = [topRow[0]!, topRow[topRow.length - 1]!].map((chair) => ({
  seat: chair.index,
  x: chair.x,
  y: chair.y - CHAIR_RADIUS - NAME_GAP,
  anchor: 'middle' as const,
  baseline: 'alphabetic' as const,
}));

export const FAMILY_NAMES = [
  { seat: 3, x: 1468, y: 868, anchor: 'start', baseline: 'central' },
  { seat: 4, x: 1396, y: 948, anchor: 'start', baseline: 'central' },
  { seat: 5, x: 1284, y: 948, anchor: 'end', baseline: 'central' },
  { seat: 6, x: 1212, y: 868, anchor: 'end', baseline: 'central' },
] as const;

/** Rough advance widths of the UI face at weight 500, in em, for sizing chips on the server. */
export function textEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    if (ch === ' ') em += 0.27;
    else if (/[0-9]/.test(ch)) em += 0.6;
    else if (/[.,·'’]/.test(ch)) em += 0.28;
    else if (/[mмшщжюфMМШЩЖЮФWw]/.test(ch)) em += 0.84;
    else if (/[il|1ії]/.test(ch)) em += 0.27;
    else if (ch === ch.toUpperCase() && ch !== ch.toLowerCase()) em += 0.68;
    else em += 0.54;
  }
  return em;
}

/** A step that runs table by table: its start, the gap per table and, for chairs, per seat. */
export interface Wave {
  at: number;
  step: number;
  seat?: number;
}

/**
 * Start times in seconds; durations live in the CSS. About ten seconds in all, and each step
 * starts before the previous one has settled. The family's chip stays from its arrival until
 * the four have sat down, about two seconds; their names follow once it has faded. `end` is
 * when the last of them has faded in. The waves reach the CSS as custom properties of the
 * drawing, so a chair carries no time of its own: its table and its place among its siblings
 * give it.
 */
export const TIMES = {
  walls: 2,
  fill: { at: 1.5, for: 0.7 },
  stage: 1.9,
  danceFloor: 2.15,
  table: { at: 2.6, step: 0.22 },
  chair: { at: 3.55, step: 0.3, seat: 0.025 },
  guest: { at: 5.3, step: 0.36, seat: 0.035 },
  familyIn: 7.2,
  familyMove: 7.9,
  chipOut: 9.3,
  names: 9.75,
  count: { at: 9.2, step: 0.06 },
  end: 10.05,
} as const satisfies Record<string, number | Wave | { at: number; for: number }>;

/** When a wave reaches the table of this order, and the seat of this place at it. */
export const startOf = (wave: Wave, order: number, seat = 0): number =>
  wave.at + order * wave.step + seat * (wave.seat ?? 0);

/** Each wall starts where the last one ended, at one pen speed, so corners never pause. */
export const WALL_TIMES = (() => {
  const total = WALLS.reduce((sum, w) => sum + w.length, 0);
  let at = 0;
  return WALLS.map((wall) => {
    const span = (wall.length / total) * TIMES.walls;
    const time = { at, for: span };
    at += span;
    return time;
  });
})();

export const orderOf = (id: string): number => ORDER.indexOf(id as (typeof ORDER)[number]);

/** Seconds rounded to milliseconds, as CSS wants them. */
export const s = (seconds: number): string => `${Math.round(seconds * 1000) / 1000}s`;

/**
 * Seat layout: a pure function of an element, shared by the editor, the PDF and the finder.
 *
 * Index rule (assignments are keyed by element and index, so it has to stay stable):
 * - round: index i sits at -90° + i * 360° / n (seat 0 on top, clockwise).
 * - other tables: every shape has lines (runs of seats along outer edges). A fixed sequence of
 *   lines is derived from the geometry alone and seat i belongs to the i-th entry, so changing
 *   the seat count only adds or removes the tail; a seat never changes its side, and seats on
 *   one side keep their order. With `ends` the end seats take the first indices. On rect and
 *   banquet tables the two long sides alternate, so 2k and 2k+1 face each other, whatever the
 *   size or module count. On T and U tables a change of size or shape may move lines around.
 */
import {
  CHAIR_OFFSET_CM,
  CHAIR_SIZE_CM,
  DEFAULT_PARAMS,
  isTableType,
  MAX_SEATS_PER_ELEMENT,
  MIN_SEAT_PITCH_CM,
  SEAT_PITCH_CM,
  type ElementShape,
  type PlacedElement,
  type ShapeParams,
} from './shapes.js';
import { normalizeAngle, rotatePoint, round2, type Point } from './math.js';

export interface Seat extends Point {
  index: number;
  /** Direction from the table to the chair, clockwise degrees in [0, 360). */
  angle: number;
}

export interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Segment {
  from: Point;
  to: Point;
}

interface Line {
  /** Modules of one long side are separate segments, so no chair straddles a joint. */
  segments: Segment[];
  angle: number;
  end: boolean;
}

/** Keeps chairs of the two edges of an inner corner apart. */
const CORNER_INSET = CHAIR_OFFSET_CM + CHAIR_SIZE_CM / 2;

export const paramsOf = (element: Pick<ElementShape, 'type' | 'shapeParams'>): ShapeParams => ({
  ...DEFAULT_PARAMS[element.type],
  ...element.shapeParams,
});

/** Rectangles of the table top in the element's own frame (centre at 0,0). */
export function partsOf(element: Pick<ElementShape, 'type' | 'w' | 'h' | 'shapeParams'>): Part[] {
  const { type, w, h } = element;
  const params = paramsOf(element);
  const left = -w / 2;
  const top = -h / 2;
  if (type === 'banquet') {
    const modules = params.modules!;
    return Array.from({ length: modules }, (_, i) => ({
      x: left + (i * w) / modules,
      y: top,
      w: w / modules,
      h,
    }));
  }
  if (type === 't') {
    const d = params.depth!;
    return [
      { x: left, y: top, w, h: d },
      { x: -d / 2, y: top + d, w: d, h: h - d },
    ];
  }
  if (type === 'u') {
    const d = params.depth!;
    return [
      { x: left, y: top, w, h: d },
      { x: left, y: top + d, w: d, h: h - d },
      { x: w / 2 - d, y: top + d, w: d, h: h - d },
    ];
  }
  return [{ x: left, y: top, w, h }];
}

const run = (x1: number, y1: number, x2: number, y2: number): Segment => ({
  from: { x: x1, y: y1 },
  to: { x: x2, y: y2 },
});

const side = (angle: number, ...segments: Segment[]): Line => ({ angle, segments, end: false });
const endSide = (angle: number, segment: Segment): Line => ({
  angle,
  segments: [segment],
  end: true,
});

const lengthOf = (s: Segment) => Math.max(0, s.to.x - s.from.x) + Math.max(0, s.to.y - s.from.y);
const lineLength = (line: Line) => line.segments.reduce((sum, s) => sum + lengthOf(s), 0);

function linesOf(element: ElementShape): Line[] {
  const { type, w, h } = element;
  const params = paramsOf(element);
  const [l, r, t, b] = [-w / 2, w / 2, -h / 2, h / 2];
  const inset = CORNER_INSET;
  const lines: Line[] = [];

  if (type === 'rect' || type === 'banquet') {
    const parts = partsOf(element);
    lines.push(side(270, ...parts.map((p) => run(p.x, t, p.x + p.w, t))));
    lines.push(side(90, ...parts.map((p) => run(p.x, b, p.x + p.w, b))));
    lines.push(endSide(180, run(l, t, l, b)), endSide(0, run(r, t, r, b)));
  } else if (type === 't') {
    const d = params.depth!;
    lines.push(side(270, run(l, t, r, t)));
    lines.push(side(180, run(-d / 2, t + d + inset, -d / 2, b)));
    lines.push(side(0, run(d / 2, t + d + inset, d / 2, b)));
    lines.push(side(90, run(l, t + d, -d / 2 - inset, t + d)));
    lines.push(side(90, run(d / 2 + inset, t + d, r, t + d)));
    lines.push(endSide(180, run(l, t, l, t + d)), endSide(0, run(r, t, r, t + d)));
    lines.push(endSide(90, run(-d / 2, b, d / 2, b)));
  } else if (type === 'u') {
    const d = params.depth!;
    lines.push(side(270, run(l, t, r, t)));
    lines.push(side(180, run(l, t, l, b)), side(0, run(r, t, r, b)));
    if (params.inner) {
      lines.push(side(90, run(l + d + inset, t + d, r - d - inset, t + d)));
      lines.push(side(0, run(l + d, t + d + inset, l + d, b)));
      lines.push(side(180, run(r - d, t + d + inset, r - d, b)));
    }
    lines.push(endSide(90, run(l, b, l + d, b)), endSide(90, run(r - d, b, r, b)));
  }
  return params.ends ? lines : lines.filter((line) => !line.end);
}

const fits = (line: Line, pitch: number) =>
  line.segments.reduce((sum, s) => sum + Math.floor(lengthOf(s) / pitch), 0);

/** Line of every seat index, up to the largest seat count of the shape. */
function sequenceOf(lines: Line[]): number[] {
  const counts = lines.map(() => 0);
  const sequence: number[] = [];
  const take = (i: number) => {
    counts[i]! += 1;
    sequence.push(i);
  };
  // Ties (equal long sides) go to the earlier line, which makes the two sides alternate.
  const fill = (indexes: number[], pitch: number) => {
    for (;;) {
      let best = -1;
      let room = 0;
      for (const i of indexes) {
        if (counts[i]! >= fits(lines[i]!, pitch)) continue;
        const value = lineLength(lines[i]!) / (counts[i]! + 1);
        if (value > room + 0.001) [best, room] = [i, value];
      }
      if (best < 0 || sequence.length >= MAX_SEATS_PER_ELEMENT) return;
      take(best);
    }
  };
  const ends = lines.flatMap((line, i) => (line.end ? [i] : []));
  const sides = lines.flatMap((line, i) => (line.end ? [] : [i]));
  for (let seat = 0; ; seat += 1) {
    const open = ends.filter((i) => seat < fits(lines[i]!, SEAT_PITCH_CM));
    if (open.length === 0) break;
    open.forEach(take);
  }
  fill(sides, SEAT_PITCH_CM);
  fill([...sides, ...ends], MIN_SEAT_PITCH_CM);
  return sequence;
}

const roundCapacity = (diameter: number, pitch: number) =>
  Math.min(MAX_SEATS_PER_ELEMENT, Math.floor((Math.PI * diameter) / pitch));

/** The largest seat count the shape accepts. */
export function maxSeats(element: Omit<ElementShape, 'seatCount'>): number {
  if (!isTableType(element.type)) return 0;
  if (element.type === 'round') return roundCapacity(element.w, MIN_SEAT_PITCH_CM);
  return sequenceOf(linesOf({ ...element, seatCount: 0 })).length;
}

/** Seat count for a new table: about 60 cm per person. */
export function defaultSeats(element: Omit<ElementShape, 'seatCount'>): number {
  if (!isTableType(element.type)) return 0;
  if (element.type === 'round') {
    return Math.min(maxSeats(element), Math.round((Math.PI * element.w) / SEAT_PITCH_CM));
  }
  const total = linesOf({ ...element, seatCount: 0 }).reduce(
    (sum, line) => sum + fits(line, SEAT_PITCH_CM),
    0,
  );
  return Math.min(total, maxSeats(element));
}

/** Splits `count` seats of one line over its segments as evenly as their lengths allow. */
function share(segments: Segment[], count: number): number[] {
  const lengths = segments.map(lengthOf);
  const result = lengths.map(() => 0);
  for (let seat = 0; seat < count; seat += 1) {
    let best = 0;
    let room = -1;
    lengths.forEach((length, i) => {
      const value = length / (result[i]! + 1);
      if (value > room + 0.001) [best, room] = [i, value];
    });
    result[best]! += 1;
  }
  return result;
}

function linePositions(line: Line, count: number): Point[] {
  const normal = rotatePoint({ x: CHAIR_OFFSET_CM, y: 0 }, line.angle);
  const perSegment = share(line.segments, count);
  return line.segments.flatMap((segment, s) =>
    Array.from({ length: perSegment[s]! }, (_, j) => {
      const t = (j + 0.5) / perSegment[s]!;
      return {
        x: segment.from.x + (segment.to.x - segment.from.x) * t + normal.x,
        y: segment.from.y + (segment.to.y - segment.from.y) * t + normal.y,
      };
    }),
  );
}

/** Seats in the element's own frame (centre at 0,0, not rotated), ordered by index. */
export function localSeats(element: ElementShape): Seat[] {
  if (!isTableType(element.type) || element.seatCount <= 0) return [];
  if (element.type === 'round') {
    const radius = element.w / 2 + CHAIR_OFFSET_CM;
    return Array.from({ length: element.seatCount }, (_, index) => {
      const angle = normalizeAngle(-90 + (index * 360) / element.seatCount);
      const p = rotatePoint({ x: radius, y: 0 }, angle);
      return { index, x: round2(p.x), y: round2(p.y), angle: round2(angle) };
    });
  }
  const lines = linesOf(element);
  const sequence = sequenceOf(lines).slice(0, element.seatCount);
  const counts = lines.map(() => 0);
  const ordinals = sequence.map((line) => counts[line]!++);
  const positions = lines.map((line, i) => linePositions(line, counts[i]!));
  return sequence.map((line, index) => {
    const p = positions[line]![ordinals[index]!]!;
    return { index, x: round2(p.x), y: round2(p.y), angle: lines[line]!.angle };
  });
}

/** Seats in plan coordinates. */
export function seatsOf(element: PlacedElement): Seat[] {
  return localSeats(element).map((seat) => {
    const p = rotatePoint(seat, element.rotation);
    return {
      index: seat.index,
      x: round2(element.x + p.x),
      y: round2(element.y + p.y),
      angle: round2(normalizeAngle(seat.angle + element.rotation)),
    };
  });
}

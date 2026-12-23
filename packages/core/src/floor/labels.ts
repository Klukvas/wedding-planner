/**
 * Placement of guest names around a table. Names read along the seat's outward direction
 * (radially on round tables) or, when a round table has room, inwards towards a reserved centre
 * that keeps the table number free. No two returned labels overlap.
 */
import { CHAIR_OFFSET_CM, CHAIR_SIZE_CM, isTableType, type PlacedElement } from './shapes.js';
import { partsOf, seatsOf, type Seat } from './seats.js';
import { toPlan } from './geometry.js';
import {
  circleOverlapsPolygon,
  normalizeAngle,
  polygonsOverlap,
  rotatePoint,
  round2,
  type Point,
} from './math.js';

export interface PersonName {
  firstName: string;
  lastName?: string;
}

export type MeasureText = (text: string, fontSize: number) => number;

export interface LabelOptions {
  /** In plan centimetres, like every length here; the measure function uses the same unit. */
  fontSize: number;
  measure: MeasureText;
  maxWidth?: number;
  /** Radius kept free for the table number. */
  reserveRadius?: number;
  placement?: 'auto' | 'inside' | 'outside';
}

export interface SeatLabel {
  index: number;
  text: string;
  /** Anchor next to the seat, vertically the middle of the line. */
  x: number;
  y: number;
  /** Reading direction in [-90, 90]; text is never upside down. */
  rotation: number;
  /** Whether the text starts or ends at the anchor. */
  align: 'start' | 'end';
  width: number;
  placement: 'inside' | 'outside';
  /** No room even for initials: show the name on hover or tap only. */
  hidden: boolean;
}

const PAD = 6;
const LINE_HEIGHT = 1.15;
const DEFAULT_MAX_WIDTH = 120;
const DEFAULT_RESERVE = 35;

const initial = (value: string): string => {
  const first = [...value.trim()][0];
  return first ? `${first}.` : '';
};

/** "Ім'я П." */
export function shortName({ firstName, lastName = '' }: PersonName): string {
  return [firstName.trim(), initial(lastName)].filter(Boolean).join(' ');
}

/** The longest form that fits: full, "First L.", "Fir… L.", "F. L."; null when none does. */
export function fitName(
  name: PersonName,
  maxWidth: number,
  fontSize: number,
  measure: MeasureText,
): string | null {
  const fits = (text: string) => measure(text, fontSize) <= maxWidth;
  const full = [name.firstName.trim(), name.lastName?.trim()].filter(Boolean).join(' ');
  if (fits(full)) return full;
  const short = shortName(name);
  if (fits(short)) return short;
  const tail = initial(name.lastName ?? '');
  const letters = [...name.firstName.trim()];
  for (let length = letters.length - 1; length >= 2; length -= 1) {
    const text = [`${letters.slice(0, length).join('')}…`, tail].filter(Boolean).join(' ');
    if (fits(text)) return text;
  }
  const initials = [initial(name.firstName), tail].filter(Boolean).join(' ');
  return fits(initials) ? initials : null;
}

interface Frame {
  anchor: Point;
  direction: number;
}

function frameOf(seat: Seat, placement: 'inside' | 'outside'): Frame {
  const direction = placement === 'outside' ? seat.angle : normalizeAngle(seat.angle + 180);
  const offset = placement === 'outside' ? CHAIR_SIZE_CM / 2 + PAD : CHAIR_OFFSET_CM + PAD;
  const step = rotatePoint({ x: offset, y: 0 }, direction);
  return { anchor: { x: seat.x + step.x, y: seat.y + step.y }, direction };
}

function outline(frame: Frame, width: number, fontSize: number): Point[] {
  const half = (fontSize * LINE_HEIGHT) / 2;
  return [
    { x: 0, y: -half },
    { x: width, y: -half },
    { x: width, y: half },
    { x: 0, y: half },
  ].map((corner) => {
    const p = rotatePoint(corner, frame.direction);
    return { x: frame.anchor.x + p.x, y: frame.anchor.y + p.y };
  });
}

export function layoutSeatLabels(
  element: PlacedElement,
  names: ReadonlyMap<number, PersonName>,
  options: LabelOptions,
): SeatLabel[] {
  if (!isTableType(element.type)) return [];
  const { fontSize, measure } = options;
  const maxWidth = options.maxWidth ?? DEFAULT_MAX_WIDTH;
  const reserve = options.reserveRadius ?? DEFAULT_RESERVE;
  const seats = seatsOf(element);
  const named = seats.filter((seat) => names.has(seat.index));
  if (named.length === 0) return [];

  const insideRoom = element.w / 2 - PAD - reserve;
  let placement: 'inside' | 'outside' = 'outside';
  if (element.type === 'round' && options.placement !== 'outside') {
    // Names narrow towards the centre; their inner ends must still be a line apart.
    const apart = 2 * reserve * Math.sin(Math.PI / Math.max(2, element.seatCount));
    const roomy =
      apart >= fontSize * LINE_HEIGHT &&
      named.every((s) => measure(shortName(names.get(s.index)!), fontSize) <= insideRoom);
    if (options.placement === 'inside' || roomy) placement = 'inside';
  }
  const limit = placement === 'inside' ? Math.min(maxWidth, Math.max(0, insideRoom)) : maxWidth;

  const chairs = seats.map((s) => ({ index: s.index, centre: { x: s.x, y: s.y } }));
  const tables =
    element.type === 'round'
      ? []
      : partsOf(element).map((part) =>
          [
            { x: part.x, y: part.y },
            { x: part.x + part.w, y: part.y },
            { x: part.x + part.w, y: part.y + part.h },
            { x: part.x, y: part.y + part.h },
          ].map((p) => toPlan(element, p)),
        );
  const taken: Point[][] = [];
  const blocked = (box: Point[], index: number): boolean =>
    taken.some((other) => polygonsOverlap(box, other)) ||
    (placement === 'inside'
      ? circleOverlapsPolygon({ x: element.x, y: element.y }, reserve, box)
      : chairs.some(
          (c) => c.index !== index && circleOverlapsPolygon(c.centre, CHAIR_SIZE_CM / 2, box),
        ) || tables.some((table) => polygonsOverlap(box, table)));

  return named.map((seat) => {
    const frame = frameOf(seat, placement);
    const name = names.get(seat.index)!;
    let room = limit;
    let text: string | null = null;
    let width = 0;
    // Shorten until the label clears its neighbours (inner corners of T and U tables).
    while (room > fontSize) {
      text = fitName(name, room, fontSize, measure);
      if (text === null) break;
      width = measure(text, fontSize);
      if (!blocked(outline(frame, width, fontSize), seat.index)) break;
      text = null;
      room = Math.min(width, room) * 0.8;
    }
    if (text !== null) taken.push(outline(frame, width, fontSize));
    const leftwards = Math.cos((frame.direction * Math.PI) / 180) < -1e-6;
    let rotation = leftwards ? frame.direction - 180 : frame.direction;
    if (rotation > 180) rotation -= 360;
    return {
      index: seat.index,
      text: text ?? shortName(name),
      x: round2(frame.anchor.x),
      y: round2(frame.anchor.y),
      rotation: round2(rotation),
      align: leftwards ? 'end' : 'start',
      width: round2(text === null ? 0 : width),
      placement,
      hidden: text === null,
    };
  });
}

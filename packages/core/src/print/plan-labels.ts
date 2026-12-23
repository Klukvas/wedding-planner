/**
 * Which guest names fit on the hall plan. Every table is written one way: all full names, all
 * "First L.", smaller, and when that still collides with a neighbour, the stage or a wall, all
 * its seats get numbers and the names go to a legend. No two names ever overlap.
 */
import {
  boundsOf,
  CHAIR_SIZE_CM,
  circleOverlapsPolygon,
  isTableType,
  normalizeAngle,
  partsOf,
  polygonsOverlap,
  rotatePoint,
  seatsOf,
  shortName,
  toPlan,
  type PersonName,
  type PlacedElement,
  type Point,
} from '../floor/index.js';
import { compareTables } from './lists.js';
import type { Box, PlanScale } from './paper.js';

/** Names are written on the drawing only where they stay readable. */
export const PLAN_NAMES_UP_TO: PlanScale = 100;

/** The hall together with whatever stands outside its walls, in centimetres. */
export function planBox({
  widthCm,
  heightCm,
  elements,
}: {
  widthCm: number;
  heightCm: number;
  elements: readonly PlacedElement[];
}): Box {
  let [minX, minY, maxX, maxY] = [0, 0, widthCm, heightCm];
  for (const element of elements) {
    const b = boundsOf(element, { seats: true });
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  // Half the wall line, so it is not cut at the edge of the drawing.
  const pad = 4;
  return {
    x: minX - pad,
    y: minY - pad,
    width: maxX - minX + 2 * pad,
    height: maxY - minY + 2 * pad,
  };
}

/** Sizes of the names at a scale: given on paper, returned in plan centimetres. */
export function planLabelSizes(scale: PlanScale) {
  const cm = (mm: number) => (mm * scale) / 10;
  return { fontSize: cm(1.75), minFontSize: cm(1.55), maxWidth: cm(24) };
}

/** Advance widths of Golos Text in em, rounded up by groups of similar letters. */
const WIDTHS: readonly (readonly [string, number])[] = [
  ['ij\u0456', 0.27],
  ['l\u0142 .,I\u0406', 0.34],
  ["frt\u0457\u0407-'\u2019()", 0.4],
  ['\u0433\u04911', 0.49],
  ['m', 0.89],
  ['w\u0436\u0448\u0449\u044e\u0416', 0.99],
  ['\u043c\u0444\u044b', 0.75],
  ['M\u041c\u0424', 0.87],
  ['W\u0428\u0429\u042e\u2026', 1],
];
const WIDTH_OF = new Map(WIDTHS.flatMap(([chars, em]) => [...chars].map((c) => [c, em] as const)));
const LOWER_EM = 0.62;
const UPPER_EM = 0.77;

export function printTextWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const char of text) {
    const upper = char !== char.toLowerCase();
    em += WIDTH_OF.get(char) ?? (upper ? UPPER_EM : LOWER_EM);
  }
  return em * fontSize;
}

export type PlanLabelElement = PlacedElement & { id: string; tableLabel?: string | null };

export interface PlanLabel {
  elementId: string;
  seatIndex: number;
  text: string;
  /** Anchor next to the chair, vertically the middle of the line. */
  x: number;
  y: number;
  /** In [-90, 90]: text is never upside down. */
  rotation: number;
  align: 'start' | 'end';
  width: number;
  fontSize: number;
}

export interface PlanLabelOptions {
  hall: { widthCm: number; heightCm: number };
  /** Preferred and smallest readable size, in plan centimetres. */
  fontSize: number;
  minFontSize: number;
  maxWidth: number;
}

export interface PlanLabels {
  labels: PlanLabel[];
  /** Tables whose seats are numbered instead of named. */
  numbered: Set<string>;
}

/** Room between a chair and its name, and around a name, in plan centimetres. */
const GAP = 4;

const rectangle = (x: number, y: number, w: number, h: number): Point[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

/** The corners a label covers. */
export function planLabelOutline(label: PlanLabel): Point[] {
  const half = label.fontSize * 0.55;
  const start = label.align === 'start' ? 0 : -label.width;
  return rectangle(start, -half, label.width, 2 * half).map((corner) => {
    const at = rotatePoint(corner, label.rotation);
    return { x: label.x + at.x, y: label.y + at.y };
  });
}

const fullName = ({ firstName, lastName = '' }: PersonName) =>
  [firstName.trim(), lastName.trim()].filter(Boolean).join(' ');

export function placePlanLabels(
  elements: readonly PlanLabelElement[],
  seats: ReadonlyMap<string, ReadonlyMap<number, PersonName>>,
  { hall, fontSize, minFontSize, maxWidth }: PlanLabelOptions,
): PlanLabels {
  const chairs = elements.flatMap((element) =>
    seatsOf(element).map((seat) => ({ element: element.id, index: seat.index, at: seat })),
  );
  const solids = elements.map((element) => ({
    element,
    parts: (element.type === 'round' || element.type === 'column'
      ? []
      : element.type === 't' || element.type === 'u'
        ? partsOf(element)
        : [{ x: -element.w / 2, y: -element.h / 2, w: element.w, h: element.h }]
    ).map((p) => rectangle(p.x, p.y, p.w, p.h).map((corner) => toPlan(element, corner))),
  }));
  const taken: Point[][] = [];
  const result: PlanLabels = { labels: [], numbered: new Set() };

  const inside = (p: Point) => p.x >= 0 && p.y >= 0 && p.x <= hall.widthCm && p.y <= hall.heightCm;

  const free = (box: Point[], table: PlanLabelElement, seatIndex: number) =>
    // A table standing outside the walls has no wall to respect.
    (!inside(table) || box.every(inside)) &&
    !taken.some((other) => polygonsOverlap(box, other)) &&
    !chairs.some(
      (c) =>
        (c.element !== table.id || c.index !== seatIndex) &&
        circleOverlapsPolygon(c.at, CHAIR_SIZE_CM / 2, box),
    ) &&
    !solids.some(({ element, parts }) =>
      element.type === 'round' || element.type === 'column'
        ? element.id !== table.id && circleOverlapsPolygon(element, element.w / 2, box)
        : parts.some((part) => polygonsOverlap(box, part)),
    );

  const tables = elements
    .filter((e) => isTableType(e.type) && seats.get(e.id)?.size)
    .sort(
      (a, b) => compareTables(a.tableLabel ?? '', b.tableLabel ?? '') || (a.id < b.id ? -1 : 1),
    );

  const forms = [
    { write: fullName, size: fontSize },
    { write: shortName, size: fontSize },
    { write: shortName, size: minFontSize },
  ];

  for (const table of tables) {
    const names = seats.get(table.id)!;
    const around = seatsOf(table).filter((seat) => names.has(seat.index));
    const written = forms.some(({ write, size }) => {
      const labels: PlanLabel[] = [];
      const before = taken.length;
      for (const seat of around) {
        const text = write(names.get(seat.index)!);
        const width = printTextWidth(text, size);
        const step = rotatePoint({ x: CHAIR_SIZE_CM / 2 + GAP, y: 0 }, seat.angle);
        const leftwards = Math.cos((seat.angle * Math.PI) / 180) < -1e-6;
        let rotation = normalizeAngle(leftwards ? seat.angle - 180 : seat.angle);
        if (rotation > 180) rotation -= 360;
        const label: PlanLabel = {
          elementId: table.id,
          seatIndex: seat.index,
          text,
          x: seat.x + step.x,
          y: seat.y + step.y,
          rotation,
          align: leftwards ? 'end' : 'start',
          width,
          fontSize: size,
        };
        const box = planLabelOutline(label);
        if (width > maxWidth || !free(box, table, seat.index)) {
          taken.length = before;
          return false;
        }
        taken.push(box);
        labels.push(label);
      }
      result.labels.push(...labels);
      return true;
    });
    if (!written) result.numbered.add(table.id);
  }
  return result;
}

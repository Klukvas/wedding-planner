/**
 * One drawing of an element for the editor (Konva), the PDF and "find your table".
 * Coordinates are local (centre at 0,0); apply `translate(x y) rotate(rotation)`. Text is meant
 * to stay upright: place it at the transformed point without rotating it.
 */
import { CHAIR_SIZE_CM, isTableType, type PlacedElement } from './shapes.js';
import { localSeats, paramsOf, partsOf } from './seats.js';
import { rotatePoint, round2 } from './math.js';

export type ShapeRole = 'table' | 'joint' | 'stage' | 'dance_floor' | 'bar' | 'column' | 'caption';

export type Primitive =
  | { kind: 'circle'; role: ShapeRole; cx: number; cy: number; r: number }
  | { kind: 'path'; role: ShapeRole; d: string }
  | { kind: 'chair'; index: number; cx: number; cy: number; r: number; angle: number }
  | { kind: 'text'; role: 'table-label' | 'caption'; x: number; y: number; text: string };

export type DrawnElement = PlacedElement & { tableLabel?: string | null; text?: string | null };

export interface Drawing {
  x: number;
  y: number;
  rotation: number;
  shapes: Primitive[];
}

const path = (points: [number, number][], closed = true): string =>
  points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${round2(x)} ${round2(y)}`).join(' ') +
  (closed ? ' Z' : '');

const rectPath = (w: number, h: number): string =>
  path([
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ]);

const ellipsePath = (rx: number, ry: number): string => {
  const half = (x: number) => `A${round2(rx)} ${round2(ry)} 0 1 0 ${round2(x)} 0`;
  return `M${round2(-rx)} 0 ${half(rx)} ${half(-rx)} Z`;
};

/** Outline of the whole table top, without joints between modules. */
export function outlinePath(element: PlacedElement): string {
  const { type, w, h } = element;
  const [l, r, t, b] = [-w / 2, w / 2, -h / 2, h / 2];
  const d = paramsOf(element).depth ?? 0;
  if (type === 't') {
    return path([
      [l, t],
      [r, t],
      [r, t + d],
      [d / 2, t + d],
      [d / 2, b],
      [-d / 2, b],
      [-d / 2, t + d],
      [l, t + d],
    ]);
  }
  if (type === 'u') {
    return path([
      [l, t],
      [r, t],
      [r, b],
      [r - d, b],
      [r - d, t + d],
      [l + d, t + d],
      [l + d, b],
      [l, b],
    ]);
  }
  return rectPath(w, h);
}

function bodyShapes(element: PlacedElement): Primitive[] {
  const { type, w, h } = element;
  if (type === 'round') return [{ kind: 'circle', role: 'table', cx: 0, cy: 0, r: w / 2 }];
  if (type === 'column') {
    return w === h
      ? [{ kind: 'circle', role: 'column', cx: 0, cy: 0, r: w / 2 }]
      : [{ kind: 'path', role: 'column', d: ellipsePath(w / 2, h / 2) }];
  }
  if (type === 'label') return [];
  const role: ShapeRole = isTableType(type) ? 'table' : type;
  const shapes: Primitive[] = [{ kind: 'path', role, d: outlinePath(element) }];
  if (type === 'banquet') {
    for (const part of partsOf(element).slice(1)) {
      const joint = path(
        [
          [part.x, part.y],
          [part.x, part.y + part.h],
        ],
        false,
      );
      shapes.push({ kind: 'path', role: 'joint', d: joint });
    }
  }
  return shapes;
}

export function describeElement(element: DrawnElement): Drawing {
  const shapes = bodyShapes(element);
  for (const seat of localSeats(element)) {
    shapes.push({
      kind: 'chair',
      index: seat.index,
      cx: seat.x,
      cy: seat.y,
      r: CHAIR_SIZE_CM / 2,
      angle: seat.angle,
    });
  }
  if (isTableType(element.type) && element.tableLabel) {
    // An even number of banquet modules has a joint in the middle: use the module beside it.
    const { modules = 1 } = paramsOf(element);
    const x = element.type === 'banquet' && modules % 2 === 0 ? round2(element.w / modules / 2) : 0;
    // T and U tables are hollow or narrow at their centre: the number sits in the head.
    const y =
      element.type === 't' || element.type === 'u'
        ? round2(-element.h / 2 + paramsOf(element).depth! / 2)
        : 0;
    shapes.push({ kind: 'text', role: 'table-label', x, y, text: element.tableLabel });
  }
  if (!isTableType(element.type) && element.text) {
    shapes.push({ kind: 'text', role: 'caption', x: 0, y: 0, text: element.text });
  }
  return { x: element.x, y: element.y, rotation: element.rotation, shapes };
}

const escapeXml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** SVG group of one element in plan units. Styling is left to CSS through the class names. */
export function elementSvg(element: DrawnElement): string {
  const drawing = describeElement(element);
  const rotated: string[] = [];
  const upright: string[] = [];
  for (const shape of drawing.shapes) {
    if (shape.kind === 'circle') {
      rotated.push(
        `<circle class="${shape.role}" cx="${shape.cx}" cy="${shape.cy}" r="${shape.r}"/>`,
      );
    } else if (shape.kind === 'chair') {
      rotated.push(
        `<circle class="chair" data-seat="${shape.index}" cx="${shape.cx}" cy="${shape.cy}" r="${shape.r}"/>`,
      );
    } else if (shape.kind === 'path') {
      rotated.push(`<path class="${shape.role}" d="${shape.d}"/>`);
    } else {
      const p = rotatePoint(shape, drawing.rotation);
      upright.push(
        `<text class="${shape.role}" x="${round2(drawing.x + p.x)}" y="${round2(drawing.y + p.y)}" text-anchor="middle" dominant-baseline="central">${escapeXml(shape.text)}</text>`,
      );
    }
  }
  return `<g><g transform="translate(${drawing.x} ${drawing.y}) rotate(${drawing.rotation})">${rotated.join('')}</g>${upright.join('')}</g>`;
}

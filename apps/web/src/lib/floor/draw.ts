/**
 * Canvas drawing of one element, in plan centimetres around its centre. The editor draws it once
 * into a bitmap and moves the bitmap, so nothing here runs while a table is dragged or pinched.
 */
import type { ElementDto } from '@wp/core/contracts/floor';
import {
  boundsOf,
  describeElement,
  isTableType,
  layoutSeatLabels,
  rotatePoint,
  unionBox,
  type Box,
  type SeatLabel,
} from '@wp/core/floor';
import { namesFor, type Occupant } from './scene';
import type { Theme } from './theme';

export interface ElementLook {
  element: ElementDto;
  seats: ReadonlyMap<number, Occupant>;
  /** Centimetres; null hides names. */
  font: number | null;
  selected: boolean;
  /** Caption of a fixture without its own text. */
  caption: string;
}

/** Radius of a drawn chair; smaller than its footprint so neighbours stay apart. */
export const CHAIR_DRAW_RADIUS = 15;
const NUMBER_RESERVE = 28;
const TIGHT_RESERVE = 24;
const MARGIN = 10;

let measureContext: CanvasRenderingContext2D | null = null;
const widths = new Map<string, number>();

function measurer(theme: Theme) {
  return (text: string, fontSize: number): number => {
    let width = widths.get(text);
    if (width === undefined) {
      measureContext ??= document.createElement('canvas').getContext('2d')!;
      measureContext.font = `400 100px ${theme.ui}`;
      width = measureContext.measureText(text).width;
      widths.set(text, width);
    }
    return (width * fontSize) / 100;
  };
}

/** Forget measurements made before the fonts arrived. */
export const resetTextMeasure = () => widths.clear();

export function labelsOf(look: ElementLook, theme: Theme): SeatLabel[] {
  if (look.font === null || look.seats.size === 0) return [];
  const element = { ...look.element, x: 0, y: 0 };
  const names = namesFor(look.seats);
  const options = {
    fontSize: look.font,
    measure: measurer(theme),
    reserveRadius: NUMBER_RESERVE,
    maxWidth: 110,
  };
  const labels = layoutSeatLabels(element, names, options);
  if (element.type !== 'round' || labels[0]?.placement !== 'outside') return labels;
  // Names inside never run into the next table; shortening a few of them is worth that.
  const inside = layoutSeatLabels(element, names, {
    ...options,
    placement: 'inside',
    reserveRadius: TIGHT_RESERVE,
  });
  const cut = inside.filter((label) => label.text.includes('…')).length;
  return cut <= inside.length / 3 && !inside.some((label) => label.hidden) ? inside : labels;
}

/** Everything the drawing covers, relative to the element's centre. */
export function extentOf(look: ElementLook, labels: readonly SeatLabel[]): Box {
  let box = boundsOf({ ...look.element, x: 0, y: 0 });
  for (const label of labels) {
    if (label.hidden || label.placement === 'inside') continue;
    const reach = label.width + 4;
    box = unionBox(box, {
      minX: label.x - reach,
      minY: label.y - reach,
      maxX: label.x + reach,
      maxY: label.y + reach,
    });
  }
  return {
    minX: box.minX - MARGIN,
    minY: box.minY - MARGIN,
    maxX: box.maxX + MARGIN,
    maxY: box.maxY + MARGIN,
  };
}

type Context = CanvasRenderingContext2D;

function circle(ctx: Context, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

function chair(ctx: Context, theme: Theme, x: number, y: number, occupant: Occupant | undefined) {
  if (!occupant) {
    circle(ctx, x, y, CHAIR_DRAW_RADIUS - 1);
    ctx.fillStyle = theme.table;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = theme.control;
    ctx.stroke();
    return;
  }
  circle(ctx, x, y, CHAIR_DRAW_RADIUS);
  if (occupant.declined) {
    ctx.fillStyle = theme.dangerSoft;
    ctx.fill();
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = theme.danger;
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  ctx.fillStyle = occupant.proposed ? theme.accent : theme.text;
  ctx.fill();
  if (occupant.broken) {
    circle(ctx, x, y, CHAIR_DRAW_RADIUS + 6);
    ctx.lineWidth = 3;
    ctx.strokeStyle = theme.danger;
    ctx.stroke();
  }
}

function fixture(ctx: Context, theme: Theme, look: ElementLook, path: Path2D) {
  const { element } = look;
  const { type, w, h } = element;
  ctx.fillStyle = type === 'dance_floor' ? theme.wall : theme.sunken;
  ctx.strokeStyle = look.selected ? theme.accent : theme.lineStrong;
  ctx.lineWidth = look.selected ? 3 : 1.8;
  ctx.fill(path);
  if (type === 'dance_floor') {
    // Floor boards, as on a drawing.
    ctx.beginPath();
    for (let x = -w / 2 + 80; x < w / 2 - 20; x += 80) {
      ctx.moveTo(x, -h / 2);
      ctx.lineTo(x, h / 2);
    }
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.strokeStyle = look.selected ? theme.accent : theme.lineStrong;
    ctx.lineWidth = look.selected ? 3 : 1.8;
  }
  ctx.stroke(path);
}

function spaced(ctx: Context, value: string) {
  // Not in every browser; without it the caption is only set tighter.
  if ('letterSpacing' in ctx) ctx.letterSpacing = value;
}

export function drawElement(
  ctx: Context,
  look: ElementLook,
  labels: readonly SeatLabel[],
  theme: Theme,
): void {
  const { element, seats, selected } = look;
  const drawing = describeElement({ ...element, x: 0, y: 0 });
  const table = isTableType(element.type);

  ctx.save();
  ctx.rotate((element.rotation * Math.PI) / 180);
  for (const shape of drawing.shapes) {
    if (shape.kind === 'chair') chair(ctx, theme, shape.cx, shape.cy, seats.get(shape.index));
    else if (shape.kind === 'circle' && shape.role === 'column') {
      circle(ctx, shape.cx, shape.cy, shape.r);
      ctx.fillStyle = theme.lineStrong;
      ctx.fill();
      if (selected) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = theme.accent;
        ctx.stroke();
      }
    } else if (shape.kind === 'circle') {
      circle(ctx, shape.cx, shape.cy, shape.r);
      ctx.fillStyle = selected ? theme.accentSoft : theme.table;
      ctx.fill();
      ctx.lineWidth = selected ? 3 : 1.8;
      ctx.strokeStyle = selected ? theme.accent : theme.tableLine;
      ctx.stroke();
    } else if (shape.kind === 'path') {
      const path = new Path2D(shape.d);
      if (shape.role === 'joint') {
        ctx.strokeStyle = theme.line;
        ctx.lineWidth = 1.4;
        ctx.stroke(path);
      } else if (table) {
        ctx.fillStyle = selected ? theme.accentSoft : theme.table;
        ctx.fill(path);
        ctx.lineWidth = selected ? 3 : 1.8;
        ctx.strokeStyle = selected ? theme.accent : theme.tableLine;
        ctx.stroke(path);
      } else fixture(ctx, theme, look, path);
    }
  }
  ctx.restore();

  ctx.textBaseline = 'middle';
  for (const label of labels) {
    if (label.hidden) continue;
    const occupant = seats.get(label.index);
    if (!occupant) continue;
    ctx.save();
    ctx.translate(label.x, label.y);
    ctx.rotate((label.rotation * Math.PI) / 180);
    ctx.font = `400 ${look.font}px ${theme.ui}`;
    ctx.textAlign = label.align === 'start' ? 'left' : label.align === 'end' ? 'right' : 'center';
    ctx.fillStyle = occupant.declined
      ? theme.danger
      : occupant.proposed
        ? theme.accent
        : theme.text;
    ctx.fillText(label.text, 0, 0);
    if (occupant.declined) {
      const from =
        label.align === 'start' ? 0 : label.align === 'end' ? -label.width : -label.width / 2;
      ctx.fillRect(from, -0.5, label.width, 1.4);
    }
    ctx.restore();
  }

  ctx.textAlign = 'center';
  for (const shape of drawing.shapes) {
    if (shape.kind !== 'text' || shape.role !== 'table-label') continue;
    const at = rotatePoint(shape, element.rotation);
    // Without names there is room for a larger number.
    const size = look.font === null ? 46 : 32;
    const counts = look.font !== null;
    ctx.font = `500 ${size}px ${theme.numerals}`;
    ctx.fillStyle = theme.text;
    ctx.fillText(shape.text, at.x, at.y - (counts ? 7 : 0));
    if (counts) {
      ctx.font = `400 ${Math.min(13, look.font!)}px ${theme.ui}`;
      ctx.fillStyle = theme.muted;
      ctx.fillText(`${seats.size}/${element.seatCount}`, at.x, at.y + 15);
    }
  }
  if (table) {
    if (element.locked) padlock(ctx, theme, element.tableLabel ? -34 : 0);
    return;
  }

  if (element.type === 'column') return;
  const text = element.text || look.caption;
  ctx.save();
  // Captions follow a turned fixture so that they stay inside it, but never read upside down.
  const turn = ((element.rotation % 180) + 180) % 180;
  if (turn >= 45 && turn < 135) ctx.rotate(-Math.PI / 2);
  if (element.type === 'label') {
    ctx.font = `500 ${Math.min(40, Math.max(20, element.h * 0.6))}px ${theme.display}`;
    ctx.fillStyle = selected ? theme.accent : theme.secondary;
    ctx.fillText(text, 0, 0);
  } else {
    const size = Math.min(22, Math.max(12, Math.min(element.w, element.h) * 0.24));
    ctx.font = `500 ${size}px ${theme.ui}`;
    spaced(ctx, `${size * 0.14}px`);
    ctx.fillStyle = theme.muted;
    ctx.fillText(text.toLocaleUpperCase(), 0, 0);
    spaced(ctx, '0px');
  }
  ctx.restore();
  if (element.locked) padlock(ctx, theme, -Math.min(element.h, element.w) / 2 + 18);
}

function padlock(ctx: Context, theme: Theme, y: number) {
  ctx.save();
  ctx.translate(0, y);
  ctx.strokeStyle = theme.muted;
  ctx.fillStyle = theme.muted;
  ctx.lineWidth = 2.2;
  ctx.fillRect(-7, -1, 14, 10);
  ctx.beginPath();
  ctx.arc(0, -1, 4.5, Math.PI, 0);
  ctx.stroke();
  ctx.restore();
}

export const lookKey = (look: ElementLook): string => {
  const e = look.element;
  return [
    e.type,
    e.w,
    e.h,
    e.rotation,
    e.seatCount,
    JSON.stringify(e.shapeParams),
    e.tableLabel,
    e.text,
    e.locked,
    look.font,
    look.selected,
    look.caption,
    [...look.seats]
      .map(([i, o]) => `${i}${o.firstName}|${o.lastName}|${+o.declined}${+o.proposed}${+o.broken}`)
      .join(),
  ].join('~');
};

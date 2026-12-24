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
  /** One screen pixel in centimetres: nothing that matters is thinner or smaller. */
  px: number;
  selected: boolean;
  /** Caption of a fixture without its own text. */
  caption: string;
}

/** Radius of a drawn chair; smaller than its footprint so neighbours stay apart. */
export const CHAIR_DRAW_RADIUS = 15;
const NUMBER_RESERVE = 28;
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
  return layoutSeatLabels(element, namesFor(look.seats), {
    fontSize: look.font,
    measure: measurer(theme),
    reserveRadius: NUMBER_RESERVE,
    maxWidth: 110,
    // One rule for every round table: names inside, where they never run into the next one.
    placement: element.type === 'round' ? 'inside' : 'auto',
  });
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

/** Thinner than this on screen, an anti-aliased line turns into a faint grey. */
const HAIRLINE_PX = 1.4;

function chair(
  ctx: Context,
  theme: Theme,
  x: number,
  y: number,
  px: number,
  occupant: Occupant | undefined,
) {
  if (!occupant) {
    circle(ctx, x, y, CHAIR_DRAW_RADIUS - 1);
    ctx.fillStyle = theme.table;
    ctx.fill();
    ctx.lineWidth = Math.max(2, HAIRLINE_PX * px);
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
  ctx.strokeStyle = look.selected ? theme.accent : theme.control;
  ctx.lineWidth = Math.max(look.selected ? 3 : 1.8, HAIRLINE_PX * look.px);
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
    ctx.strokeStyle = look.selected ? theme.accent : theme.control;
    ctx.lineWidth = Math.max(look.selected ? 3 : 1.8, HAIRLINE_PX * look.px);
  }
  ctx.stroke(path);
}

/**
 * The table number with "taken/total" under it. Without names both are sized in screen pixels, so
 * that they stay readable when the whole hall is on screen.
 */
function tableNumber(
  ctx: Context,
  theme: Theme,
  look: ElementLook,
  shape: { x: number; y: number; text: string },
) {
  const { element, px } = look;
  const jointed = element.type === 'banquet' && shape.x !== 0;
  const at = rotatePoint({ x: jointed ? 0 : shape.x, y: shape.y }, element.rotation);
  const long = element.type === 'rect' || element.type === 'banquet';
  const arm = element.shapeParams.depth ?? Math.min(element.w, element.h);
  const least = element.type === 't' || element.type === 'u' ? arm : Math.min(element.w, element.h);
  // The text stays upright, so a long table turned on its side offers its depth across.
  const turned = Math.abs((((element.rotation % 180) + 180) % 180) - 90) < 45;
  const across = long ? (turned ? element.h : element.w) : least;
  const down = long ? (turned ? element.w : element.h) : least;
  const named = look.font !== null;
  const size = named ? 32 : Math.min(Math.max(46, 17 * px), least * 0.55);
  const small = named ? Math.min(18, Math.max(13, 11 * px)) : 11 * px;
  const count = `${look.seats.size}/${element.seatCount}`;
  ctx.font = `400 ${small}px ${theme.ui}`;
  const countWidth = ctx.measureText(count).width;
  const stacked =
    element.seatCount > 0 && size * 0.8 + small * 1.2 <= down * 0.9 && countWidth <= across * 0.9;
  ctx.font = `500 ${size}px ${theme.numerals}`;
  const numberWidth = ctx.measureText(shape.text).width;
  const gap = small * 0.6;
  // A shallow table seen from far has no room for two lines, but plenty along its length.
  const beside =
    !stacked &&
    long &&
    element.seatCount > 0 &&
    small <= down * 0.9 &&
    numberWidth + gap + countWidth <= across * 0.9;
  const width = beside ? numberWidth + gap + countWidth : Math.max(numberWidth, size * 1.4);
  const middle = stacked ? (named ? 7 : small * 0.55) : 0;
  if (jointed) {
    // Centred on a joint between two sections: the line must not strike the number through.
    ctx.fillStyle = look.selected ? theme.accentSoft : theme.table;
    const height = size + (stacked ? small : 0);
    ctx.fillRect(at.x - width / 2, at.y - height / 2, width, height);
  }
  const numberAt = beside ? at.x - (width - numberWidth) / 2 : at.x;
  ctx.fillStyle = theme.text;
  ctx.fillText(shape.text, numberAt, at.y - middle);
  if (!stacked && !beside) return;
  ctx.font = `400 ${small}px ${theme.ui}`;
  ctx.fillStyle = theme.muted;
  if (beside) ctx.fillText(count, at.x + (width - countWidth) / 2, at.y);
  else ctx.fillText(count, at.x, at.y + (named ? 15 : size * 0.45));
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
  // Outlines keep a minimum on screen, or they fade away when the whole hall is shown.
  const line = (width: number) => Math.max(width, HAIRLINE_PX * look.px);

  ctx.save();
  ctx.rotate((element.rotation * Math.PI) / 180);
  for (const shape of drawing.shapes) {
    if (shape.kind === 'chair')
      chair(ctx, theme, shape.cx, shape.cy, look.px, seats.get(shape.index));
    else if (shape.kind === 'circle' && shape.role === 'column') {
      circle(ctx, shape.cx, shape.cy, shape.r);
      ctx.fillStyle = theme.control;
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
      ctx.lineWidth = line(selected ? 3 : 1.8);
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
        ctx.lineWidth = line(selected ? 3 : 1.8);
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
    tableNumber(ctx, theme, look, shape);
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
  // Like names, captions are never smaller than 9 px on screen; 10 covers the rounding of `px`.
  const legible = 10 * look.px;
  if (element.type === 'label') {
    const size = Math.max(legible, Math.min(40, Math.max(20, element.h * 0.6)));
    ctx.font = `500 ${size}px ${theme.display}`;
    ctx.fillStyle = selected ? theme.accent : theme.secondary;
    ctx.fillText(text, 0, 0);
  } else {
    const size = Math.max(
      legible,
      Math.min(22, Math.max(12, Math.min(element.w, element.h) * 0.24)),
    );
    ctx.font = `500 ${size}px ${theme.ui}`;
    spaced(ctx, `${size * 0.14}px`);
    ctx.fillStyle = theme.muted;
    const caption = text.toUpperCase();
    // A fixture too small for readable words says nothing rather than spill over its edges.
    if (
      size <= Math.min(element.w, element.h) * 0.9 &&
      ctx.measureText(caption).width <= Math.max(element.w, element.h) * 0.95
    ) {
      ctx.fillText(caption, 0, 0);
    }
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
    look.px,
    look.selected,
    look.caption,
    [...look.seats]
      .map(([i, o]) => `${i}${o.firstName}|${o.lastName}|${+o.declined}${+o.proposed}${+o.broken}`)
      .join(),
  ].join('~');
};

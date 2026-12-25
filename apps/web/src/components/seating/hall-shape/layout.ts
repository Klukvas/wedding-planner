/**
 * Where the mini-plan draws the hall and puts its buttons, in CSS pixels. The buttons sit in a
 * gutter around the hall, never over it, and never closer to each other than one touch target.
 */
import type { Box, HallSide, Point } from '@wp/core/floor';
import type { Spot } from './spots';

/** A touch target. */
export const SPOT_SIZE = 44;
/** Centre to centre of two neighbouring buttons. */
const PITCH = 48;
/** Room around the hall for a button and some air. */
export const GUTTER = 56;
/** The hall is drawn no taller than this, so the list beside it stays in view. */
const MAX_DRAWN_HEIGHT = 280;
/** A wall row holds three buttons between its two corners. */
const MIN_FRAME = 2 * PITCH + 2 * PITCH - GUTTER;

export interface MiniLayout {
  width: number;
  height: number;
  scale: number;
  /** Where the hall's box is drawn. */
  drawn: { left: number; top: number; right: number; bottom: number };
  /** The rectangle the buttons go around: the drawn box, grown to hold a row of buttons. */
  frame: { left: number; top: number; right: number; bottom: number };
  toScreen: (p: Point) => Point;
}

export function miniLayout(box: Box, width: number): MiniLayout {
  const boxWidth = Math.max(1, box.maxX - box.minX);
  const boxHeight = Math.max(1, box.maxY - box.minY);
  const room = Math.max(0, width - 2 * GUTTER);
  const scale = Math.min(room / boxWidth, MAX_DRAWN_HEIGHT / boxHeight);
  const drawnWidth = boxWidth * scale;
  const drawnHeight = boxHeight * scale;
  const frameWidth = Math.max(drawnWidth, Math.min(room, MIN_FRAME));
  const frameHeight = Math.max(drawnHeight, MIN_FRAME);
  const height = frameHeight + 2 * GUTTER;
  const cx = width / 2;
  const cy = height / 2;
  const drawn = {
    left: cx - drawnWidth / 2,
    top: cy - drawnHeight / 2,
    right: cx + drawnWidth / 2,
    bottom: cy + drawnHeight / 2,
  };
  return {
    width,
    height,
    scale,
    drawn,
    frame: {
      left: cx - frameWidth / 2,
      top: cy - frameHeight / 2,
      right: cx + frameWidth / 2,
      bottom: cy + frameHeight / 2,
    },
    toScreen: (p) => ({
      x: drawn.left + (p.x - box.minX) * scale,
      y: drawn.top + (p.y - box.minY) * scale,
    }),
  };
}

/** Moves the wanted positions apart to `PITCH`, keeping them within [low, high] when they fit. */
export function spread(wanted: readonly number[], low: number, high: number): number[] {
  const out = wanted.map((v) => Math.min(high, Math.max(low, v)));
  for (let i = 1; i < out.length; i += 1) out[i] = Math.max(out[i]!, out[i - 1]! + PITCH);
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const limit = i === out.length - 1 ? high : out[i + 1]! - PITCH;
    out[i] = Math.min(out[i]!, limit);
  }
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Math.max(out[i]!, i === 0 ? low : out[i - 1]! + PITCH);
  }
  return out;
}

const NOMINAL = { start: 1 / 6, middle: 1 / 2, end: 5 / 6 } as const;

/** Centre of each button, by spot id. */
export function spotCentres(
  spots: readonly Spot[],
  layout: MiniLayout,
  hall: { widthCm: number; heightCm: number },
): Map<string, Point> {
  const { frame } = layout;
  const half = GUTTER / 2;
  const centres = new Map<string, Point>();
  for (const spot of spots) {
    if (spot.kind !== 'corner') continue;
    const west = spot.corner === 'nw' || spot.corner === 'sw';
    const north = spot.corner === 'nw' || spot.corner === 'ne';
    centres.set(spot.id, {
      x: west ? frame.left - half : frame.right + half,
      y: north ? frame.top - half : frame.bottom + half,
    });
  }
  for (const side of ['top', 'right', 'bottom', 'left'] as const satisfies readonly HallSide[]) {
    const row = spots.filter((s) => s.kind === 'wall' && s.side === side);
    const horizontal = side === 'top' || side === 'bottom';
    // Along the wall, where the new part would stand, or a fixed share when it cannot be added.
    const along = (spot: Spot): number => {
      if (spot.kind !== 'wall') return 0;
      const part = spot.part;
      const wall = horizontal ? hall.widthCm : hall.heightCm;
      const at =
        part?.kind === 'annex' ? part.offset + part.length / 2 : wall * NOMINAL[spot.place];
      const p = horizontal ? layout.toScreen({ x: at, y: 0 }) : layout.toScreen({ x: 0, y: at });
      return horizontal ? p.x : p.y;
    };
    const sorted = [...row].sort((a, b) => along(a) - along(b));
    const low = (horizontal ? frame.left : frame.top) - half + PITCH;
    const high = (horizontal ? frame.right : frame.bottom) + half - PITCH;
    const placed = spread(sorted.map(along), low, high);
    sorted.forEach((spot, i) => {
      const fixed =
        side === 'top'
          ? frame.top - half
          : side === 'bottom'
            ? frame.bottom + half
            : side === 'left'
              ? frame.left - half
              : frame.right + half;
      centres.set(spot.id, horizontal ? { x: placed[i]!, y: fixed } : { x: fixed, y: placed[i]! });
    });
  }
  return centres;
}

const DIRECTIONS = {
  ArrowRight: { x: 1, y: 0 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowDown: { x: 0, y: 1 },
  ArrowUp: { x: 0, y: -1 },
} as const satisfies Record<string, Point>;

/** Below this many pixels two buttons count as level with each other. */
const LEVEL = 1;
/** Sideways distance weighs more than distance ahead, so a move stays on its row. */
const SIDEWAYS_WEIGHT = 2;

/**
 * The button an arrow key moves to: the nearest one on screen in that direction, or null when
 * there is none or the key is not an arrow.
 */
export function spotInDirection(
  centres: ReadonlyMap<string, Point>,
  from: string,
  key: string,
): string | null {
  const direction = DIRECTIONS[key as keyof typeof DIRECTIONS];
  const start = centres.get(from);
  if (!direction || !start) return null;
  let best: { id: string; score: number } | null = null;
  for (const [id, centre] of centres) {
    const dx = centre.x - start.x;
    const dy = centre.y - start.y;
    const ahead = dx * direction.x + dy * direction.y;
    if (id === from || ahead < LEVEL) continue;
    const sideways = Math.abs(dx * direction.y - dy * direction.x);
    const score = ahead + SIDEWAYS_WEIGHT * sideways;
    if (!best || score < best.score) best = { id, score };
  }
  return best?.id ?? null;
}

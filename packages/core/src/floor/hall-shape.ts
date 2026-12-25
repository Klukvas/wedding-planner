/**
 * The shape of a hall: a W×H room with cut corners and rectangular annexes on its walls.
 *
 * Parts are stored exactly as the user entered them and normalized every time they are read, by
 * `hallShape`, on the server and in the browser alike. The clamping rules below therefore decide
 * how every stored hall is drawn: changing them redraws existing halls. The outline snapshot test
 * pins them. All results are whole centimetres (integer maths, `Math.floor` only), so both sides
 * compute identical numbers.
 *
 * Rules, in order:
 * 1. Only the first cut per corner and the first `maxAnnexes` annexes count.
 * 2. A cut leaves at least `minWall` of each wall it touches.
 * 3. Two cuts on one wall leave `minWall` between them; both shrink proportionally.
 * 4. Opposite corners keep a `minWall` passage: when both their width and height sums are too big,
 *    both heights shrink proportionally.
 * 5. A cut below `minCut` on either side is dropped.
 * 6. Annexes are trimmed to the free stretch of their wall (never onto a cut), dropped when shorter
 *    than `minAnnexLength`, and dropped when they overlap an annex kept earlier on that wall.
 */
import { z } from 'zod';
import { boxesOverlap, boxOfPoints, type Box, type Point } from './math.js';
import type { HallSide, HallSize } from './geometry.js';

export const HALL_CORNERS = ['nw', 'ne', 'se', 'sw'] as const;
export type HallCorner = (typeof HALL_CORNERS)[number];
const HALL_WALLS = ['top', 'right', 'bottom', 'left'] as const satisfies readonly HallSide[];

export const HALL_LIMITS = {
  minCut: 50,
  minAnnexLength: 100,
  minAnnexDepth: 50,
  maxCm: 20_000,
  /** The smallest element coordinate is -10 000 cm, so a left or top annex stays reachable. */
  maxAnnexDepth: 10_000,
  minWall: 100,
  maxAnnexes: 8,
  maxParts: 12,
} as const;

const cm = (min: number, max: number) => z.number().int().min(min).max(max);

export const hallCutSchema = z.strictObject({
  kind: z.literal('cut'),
  corner: z.enum(HALL_CORNERS),
  w: cm(HALL_LIMITS.minCut, HALL_LIMITS.maxCm),
  h: cm(HALL_LIMITS.minCut, HALL_LIMITS.maxCm),
});

export const hallAnnexSchema = z.strictObject({
  kind: z.literal('annex'),
  side: z.enum(HALL_WALLS),
  /** Along the wall from its left end (top/bottom) or top end (left/right). */
  offset: cm(0, HALL_LIMITS.maxCm),
  length: cm(HALL_LIMITS.minAnnexLength, HALL_LIMITS.maxCm),
  depth: cm(HALL_LIMITS.minAnnexDepth, HALL_LIMITS.maxAnnexDepth),
});

export const hallPartSchema = z.discriminatedUnion('kind', [hallCutSchema, hallAnnexSchema]);

export type HallCut = z.infer<typeof hallCutSchema>;
export type HallAnnex = z.infer<typeof hallAnnexSchema>;
export type HallPart = z.infer<typeof hallPartSchema>;

const hasOneCutPerCorner = (parts: readonly HallPart[]): boolean => {
  const corners = parts.flatMap((p) => (p.kind === 'cut' ? [p.corner] : []));
  return new Set(corners).size === corners.length;
};

/** No default on purpose: a patch without `parts` must keep the stored ones. */
export const hallPartsSchema = z
  .array(hallPartSchema)
  .max(HALL_LIMITS.maxParts)
  .refine(hasOneCutPerCorner, 'duplicate_corner')
  .refine(
    (parts) => parts.filter((p) => p.kind === 'annex').length <= HALL_LIMITS.maxAnnexes,
    'too_many_annexes',
  );

/** Indices of the parts that count: the first cut per corner and the first annexes. */
function countedIndices(parts: readonly HallPart[]): Set<number> {
  const corners = new Set<HallCorner>();
  let annexes = 0;
  const counted = new Set<number>();
  parts.forEach((part, index) => {
    if (part.kind === 'cut') {
      if (corners.has(part.corner)) return;
      corners.add(part.corner);
    } else {
      if (annexes >= HALL_LIMITS.maxAnnexes) return;
      annexes += 1;
    }
    counted.add(index);
  });
  return counted;
}

/** Stored or old data as valid parts; never throws. Invalid and surplus items are left out. */
export function readHallParts(json: unknown): HallPart[] {
  if (!Array.isArray(json)) return [];
  const valid = json.flatMap((item: unknown) => {
    const parsed = hallPartSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  const counted = countedIndices(valid);
  return valid.filter((_, index) => counted.has(index));
}

/** A wall segment of the outline with the direction it faces outwards. */
export interface HallWall {
  from: Point;
  to: Point;
  side: HallSide;
}

export interface HallShape {
  /** Clockwise on screen (y down). Without parts exactly (0,0) (W,0) (W,H) (0,H). */
  readonly outline: readonly Point[];
  /** Bounds of the outline; left and top annexes make it negative. */
  readonly box: Box;
  /** The cut corners after clamping, for drawing. */
  readonly voids: readonly Box[];
  /** Everything within `box` that is not the hall, as disjoint rectangles. */
  readonly outside: readonly Box[];
  /** The parts that count after clamping, in input order: the input indices not in `dropped`. */
  readonly parts: readonly HallPart[];
  /** Input indices of the parts that do not fit. */
  readonly dropped: readonly number[];
  /** No part counts: the hall is the plain W×H room. */
  readonly isRectangle: boolean;
}

type CutSizes = Record<HallCorner, { w: number; h: number } | null>;

/** Scales a pair down to `limit` when its sum exceeds it. */
function fitPair(a: number, b: number, limit: number): [number, number] {
  const sum = a + b;
  if (sum <= limit) return [a, b];
  return [Math.floor((a * limit) / sum), Math.floor((b * limit) / sum)];
}

interface Indexed<T> {
  index: number;
  part: T;
}

function clampCuts(cuts: readonly Indexed<HallCut>[], width: number, height: number) {
  const maxW = Math.max(0, Math.floor(width) - HALL_LIMITS.minWall);
  const maxH = Math.max(0, Math.floor(height) - HALL_LIMITS.minWall);
  const size: CutSizes = { nw: null, ne: null, se: null, sw: null };
  for (const { part } of cuts) {
    size[part.corner] = {
      w: Math.min(Math.max(0, Math.floor(part.w)), maxW),
      h: Math.min(Math.max(0, Math.floor(part.h)), maxH),
    };
  }
  const get = (corner: HallCorner) => size[corner] ?? { w: 0, h: 0 };
  const pair = (a: HallCorner, b: HallCorner, key: 'w' | 'h', limit: number) => {
    const [first, second] = fitPair(get(a)[key], get(b)[key], limit);
    if (size[a]) size[a] = { ...size[a], [key]: first };
    if (size[b]) size[b] = { ...size[b], [key]: second };
  };
  pair('nw', 'ne', 'w', maxW);
  pair('sw', 'se', 'w', maxW);
  pair('nw', 'sw', 'h', maxH);
  pair('ne', 'se', 'h', maxH);
  for (const [a, b] of [
    ['nw', 'se'],
    ['ne', 'sw'],
  ] as const) {
    if (get(a).w + get(b).w > maxW && get(a).h + get(b).h > maxH) pair(a, b, 'h', maxH);
  }
  const kept: Indexed<HallCut>[] = [];
  const dropped: number[] = [];
  for (const { index, part } of cuts) {
    const s = get(part.corner);
    if (s.w < HALL_LIMITS.minCut || s.h < HALL_LIMITS.minCut) {
      dropped.push(index);
      size[part.corner] = null;
    } else kept.push({ index, part: { ...part, w: s.w, h: s.h } });
  }
  return { kept, dropped, size };
}

/** The part of each wall that no cut takes, as [start, end] along the wall. */
function freeStretches(size: CutSizes, width: number, height: number) {
  const w = (c: HallCorner) => size[c]?.w ?? 0;
  const h = (c: HallCorner) => size[c]?.h ?? 0;
  return {
    top: [w('nw'), width - w('ne')],
    right: [h('ne'), height - h('se')],
    bottom: [w('sw'), width - w('se')],
    left: [h('nw'), height - h('sw')],
  } satisfies Record<HallSide, [number, number]>;
}

function fitAnnexes(
  annexes: readonly Indexed<HallAnnex>[],
  free: Record<HallSide, [number, number]>,
) {
  const kept: Indexed<HallAnnex>[] = [];
  const dropped: number[] = [];
  for (const { index, part } of annexes) {
    const [low, high] = free[part.side];
    const start = Math.max(Math.floor(part.offset), low);
    const end = Math.min(Math.floor(part.offset) + Math.floor(part.length), high);
    const depth = Math.min(Math.floor(part.depth), HALL_LIMITS.maxAnnexDepth);
    const overlaps = kept.some(
      (k) =>
        k.part.side === part.side && start < k.part.offset + k.part.length && k.part.offset < end,
    );
    if (end - start < HALL_LIMITS.minAnnexLength || depth < HALL_LIMITS.minAnnexDepth || overlaps) {
      dropped.push(index);
    } else kept.push({ index, part: { ...part, offset: start, length: end - start, depth } });
  }
  return { kept, dropped };
}

const p = (x: number, y: number): Point => ({ x, y });

/** The four outward vertices of an annex, in clockwise walking order along its wall. */
function annexBump(a: HallAnnex, width: number, height: number): Point[] {
  const s = a.offset;
  const e = a.offset + a.length;
  const d = a.depth;
  switch (a.side) {
    case 'top':
      return [p(s, 0), p(s, -d), p(e, -d), p(e, 0)];
    case 'right':
      return [p(width, s), p(width + d, s), p(width + d, e), p(width, e)];
    case 'bottom':
      return [p(e, height), p(e, height + d), p(s, height + d), p(s, height)];
    case 'left':
      return [p(0, e), p(-d, e), p(-d, s), p(0, s)];
  }
}

/** Removes repeated, in-line and back-tracking vertices, cyclically, until nothing changes. */
function cleanOutline(points: readonly Point[]): Point[] {
  const out = [...points];
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i += 1) {
      const prev = out[(i - 1 + out.length) % out.length]!;
      const cur = out[i]!;
      const next = out[(i + 1) % out.length]!;
      const cross = (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
      if (cross === 0) {
        out.splice(i, 1);
        changed = true;
        i -= 1;
      }
    }
  }
  return out;
}

function buildOutline(size: CutSizes, annexes: readonly HallAnnex[], W: number, H: number) {
  const w = (c: HallCorner) => size[c]?.w ?? 0;
  const h = (c: HallCorner) => size[c]?.h ?? 0;
  const on = (side: HallSide, descending: boolean) =>
    annexes
      .filter((a) => a.side === side)
      .sort((a, b) => (descending ? b.offset - a.offset : a.offset - b.offset))
      .flatMap((a) => annexBump(a, W, H));
  const start = p(w('nw'), 0);
  const clean = cleanOutline([
    start,
    ...on('top', false),
    p(W - w('ne'), 0),
    p(W - w('ne'), h('ne')),
    p(W, h('ne')),
    ...on('right', false),
    p(W, H - h('se')),
    p(W - w('se'), H - h('se')),
    p(W - w('se'), H),
    ...on('bottom', true),
    p(w('sw'), H),
    p(w('sw'), H - h('sw')),
    p(0, H - h('sw')),
    ...on('left', true),
    p(0, h('nw')),
    p(w('nw'), h('nw')),
  ]);
  // Cleaning is cyclic and may rotate the list; the walk starts at the top wall when it can.
  const at = clean.findIndex((v) => v.x === start.x && v.y === start.y);
  return at > 0 ? [...clean.slice(at), ...clean.slice(0, at)] : clean;
}

function voidOf(cut: HallCut, W: number, H: number): Box {
  const minX = cut.corner === 'nw' || cut.corner === 'sw' ? 0 : W - cut.w;
  const minY = cut.corner === 'nw' || cut.corner === 'ne' ? 0 : H - cut.h;
  return { minX, minY, maxX: minX + cut.w, maxY: minY + cut.h };
}

function onEdge(outline: readonly Point[], q: Point): boolean {
  return outline.some((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    const within = (v: number, x: number, y: number) =>
      v >= Math.min(x, y) - 1e-9 && v <= Math.max(x, y) + 1e-9;
    return a.x === b.x
      ? Math.abs(q.x - a.x) <= 1e-9 && within(q.y, a.y, b.y)
      : Math.abs(q.y - a.y) <= 1e-9 && within(q.x, a.x, b.x);
  });
}

function evenOdd(outline: readonly Point[], q: Point): boolean {
  let inside = false;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  });
  return inside;
}

/** Cells of the outline's grid lines that lie outside it; runs in a row are merged. */
function outsideCells(outline: readonly Point[]): Box[] {
  const xs = [...new Set(outline.map((v) => v.x))].sort((a, b) => a - b);
  const ys = [...new Set(outline.map((v) => v.y))].sort((a, b) => a - b);
  return ys.slice(1).flatMap((maxY, j) => outsideRow(outline, xs, ys[j]!, maxY));
}

function outsideRow(outline: readonly Point[], xs: readonly number[], minY: number, maxY: number) {
  const cells: Box[] = [];
  let runFrom: number | null = null;
  for (let i = 0; i + 1 < xs.length; i += 1) {
    const isOutside = !evenOdd(outline, p((xs[i]! + xs[i + 1]!) / 2, (minY + maxY) / 2));
    if (isOutside && runFrom === null) runFrom = xs[i]!;
    if (!isOutside && runFrom !== null) {
      cells.push({ minX: runFrom, minY, maxX: xs[i]!, maxY });
      runFrom = null;
    }
  }
  if (runFrom !== null) cells.push({ minX: runFrom, minY, maxX: xs.at(-1)!, maxY });
  return cells;
}

/** Normalizes the parts against the room and builds the outline. Never throws. */
export function hallShape({ widthCm: W, heightCm: H, parts = [] }: HallSize): HallShape {
  const counted = countedIndices(parts);
  const surplus = parts.flatMap((_, index) => (counted.has(index) ? [] : [index]));
  const cuts: Indexed<HallCut>[] = [];
  const annexes: Indexed<HallAnnex>[] = [];
  parts.forEach((part, index) => {
    if (!counted.has(index)) return;
    if (part.kind === 'cut') cuts.push({ index, part });
    else annexes.push({ index, part });
  });
  const clamped = clampCuts(cuts, W, H);
  const fitted = fitAnnexes(annexes, freeStretches(clamped.size, W, H));
  const kept = [...clamped.kept, ...fitted.kept].sort((a, b) => a.index - b.index);
  const outline = buildOutline(
    clamped.size,
    fitted.kept.map((k) => k.part),
    W,
    H,
  );
  return {
    outline,
    box: boxOfPoints(outline),
    voids: clamped.kept.map((k) => voidOf(k.part, W, H)),
    outside: outsideCells(outline),
    parts: kept.map((k) => k.part),
    dropped: [...surplus, ...clamped.dropped, ...fitted.dropped].sort((a, b) => a - b),
    isRectangle: kept.length === 0,
  };
}

/** A point on a wall counts as inside. */
export function pointInHall(shape: HallShape, q: Point): boolean {
  const { box } = shape;
  if (q.x < box.minX || q.x > box.maxX || q.y < box.minY || q.y > box.maxY) return false;
  if (shape.isRectangle) return true;
  return onEdge(shape.outline, q) || evenOdd(shape.outline, q);
}

/** The box, shrunk by `tol` on every side, lies within the hall; walls may touch it. */
export function boxInHall(shape: HallShape, b: Box, tol = 0.5): boolean {
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const inner = {
    minX: Math.min(b.minX + tol, cx),
    minY: Math.min(b.minY + tol, cy),
    maxX: Math.max(b.maxX - tol, cx),
    maxY: Math.max(b.maxY - tol, cy),
  };
  const { box } = shape;
  const within =
    inner.minX >= box.minX &&
    inner.minY >= box.minY &&
    inner.maxX <= box.maxX &&
    inner.maxY <= box.maxY;
  return within && !shape.outside.some((cell) => boxesOverlap(inner, cell));
}

/** Every wall segment of the outline, in outline order, with its outward direction. */
export function wallsOf(shape: HallShape): HallWall[] {
  const { outline } = shape;
  return outline.map((from, i) => {
    const to = outline[(i + 1) % outline.length]!;
    const side: HallSide =
      to.x > from.x ? 'top' : to.x < from.x ? 'bottom' : to.y > from.y ? 'right' : 'left';
    return { from, to, side };
  });
}

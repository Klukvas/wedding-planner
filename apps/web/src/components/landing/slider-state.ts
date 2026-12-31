/**
 * Arithmetic of the endless invitation slider, kept pure so it is unit tested. The row holds the
 * real cards in the middle and `sets` copies of them on each side; card indices count all of them.
 * `lefts` are the scroll positions at which each card sits at the start edge.
 */

/** The longest row of copies on one side; more would only cost nodes on very wide screens. */
const MAX_SETS = 8;

/** `index` brought into 0..count-1, also from below zero. */
export const wrap = (index: number, count: number) => ((index % count) + count) % count;

/** Cards to add to `index`, always a whole number of sets, to bring it into the real set. */
export const recentre = (index: number, count: number, sets: number) =>
  sets * count + wrap(index, count) - index;

/**
 * Recentre the scroll position and the glide aim together. The aim moves by the same whole sets;
 * if it would sit closer than one set to either end of the copies, only the aim is nudged back.
 */
export function recentreGlide(
  atScroll: number,
  aim: number | null,
  count: number,
  sets: number,
): { from: number; aim: number | null } {
  const by = recentre(atScroll, count, sets);
  const from = atScroll + by;
  if (aim === null) return { from, aim: null };
  let next = aim + by;
  const total = (2 * sets + 1) * count;
  while (next < count) next += count;
  while (next >= total - count) next -= count;
  return { from, aim: next };
}

/** The card whose start is closest to the scroll position. */
export function nearestIndex(lefts: readonly number[], left: number): number {
  let best = 0;
  for (let i = 1; i < lefts.length; i += 1) {
    if (Math.abs(lefts[i]! - left) < Math.abs(lefts[best]! - left)) best = i;
  }
  return best;
}

/** The scroll position as a card index plus the part of the way to the next card. */
export function cardAt(lefts: readonly number[], left: number): number {
  if (lefts.length < 2) return 0;
  let i = 0;
  while (i < lefts.length - 2 && lefts[i + 1]! <= left) i += 1;
  return i + (left - lefts[i]!) / (lefts[i + 1]! - lefts[i]!);
}

/** The scroll position of `cardAt`'s answer: the same place in a row of another width. */
export function leftOf(lefts: readonly number[], at: number): number {
  if (lefts.length < 2) return lefts[0] ?? 0;
  const i = Math.min(Math.max(Math.floor(at), 0), lefts.length - 2);
  return lefts[i]! + (at - i) * (lefts[i + 1]! - lefts[i]!);
}

export interface Row {
  /** Width of the list, of one card, and of the start gutter (`--edge`). */
  width: number;
  card: number;
  edge: number;
  /** Distance from a card to the same card in the next set. */
  period: number;
  /** A finger flicks further than a mouse or a trackpad. */
  coarse: boolean;
}

/**
 * Sets of copies on each side: enough for the longest flick (the runway) from anywhere in the
 * real set, including the window's width past the last real card. A longer flick stops at the
 * end of the copies and the next rest brings it back.
 */
export function copiesNeeded({ width, card, edge, period, coarse }: Row): number {
  if (!(period > 0)) return 1;
  const runway = coarse ? Math.max(6 * width, 5000) : Math.max(4 * width, 3000);
  const sets = Math.max(
    Math.ceil(runway / period),
    Math.ceil((runway + width - 2 * edge - card) / period),
  );
  return Math.min(Math.max(sets, 1), MAX_SETS);
}

export type SliderKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

/**
 * The card a key or a button aims at, counted from the card already aimed at. There are no ends:
 * Home and End go to the first and the last design the shortest way round.
 */
export function stepTarget(from: number, move: SliderKey | 'prev' | 'next', count: number): number {
  switch (move) {
    case 'ArrowLeft':
    case 'prev':
      return from - 1;
    case 'ArrowRight':
    case 'next':
      return from + 1;
    case 'Home':
    case 'End': {
      const ahead = wrap((move === 'Home' ? 0 : count - 1) - from, count);
      return from + (ahead > count / 2 ? ahead - count : ahead);
    }
  }
}

export const isSliderKey = (key: string): key is SliderKey =>
  key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End';

export interface Timers {
  set: (run: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
}

const browserTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/**
 * The "being dragged" mark of the row, which turns snapping off. A drag sets it; every press
 * that ends, moved or not, lets it go `settle` ms later so the glide to the card is not cut
 * short; `dispose` drops it at once. A press alone never touches the pending release, so no
 * path leaves the mark behind.
 */
export function dragMark(mark: (on: boolean) => void, settle: number, timers = browserTimers) {
  let marked = false;
  let dragged = false;
  let pending: unknown;
  const cancel = () => {
    timers.clear(pending);
    pending = undefined;
  };
  const unmark = () => {
    cancel();
    if (!marked) return;
    marked = false;
    mark(false);
  };
  return {
    press() {
      dragged = false;
    },
    /** The press has moved far enough to be a drag. */
    drag() {
      if (dragged) return;
      dragged = true;
      cancel();
      if (marked) return;
      marked = true;
      mark(true);
    },
    /** The press ended (up or cancel); says whether it was a drag. */
    release(): boolean {
      const was = dragged;
      dragged = false;
      if (marked) {
        cancel();
        pending = timers.set(unmark, settle);
      }
      return was;
    },
    dispose: unmark,
  };
}

export type DragMark = ReturnType<typeof dragMark>;

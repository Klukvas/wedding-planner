/**
 * Arithmetic of the invitation slider, kept pure so it is unit tested. `lefts` are the scroll
 * positions at which each card sits at the start edge; `max` is the furthest the list scrolls.
 */

/** One CSS pixel of slack: browsers round scroll positions on zoomed and high-density screens. */
const SLACK = 1;

export const atStart = (left: number) => left <= SLACK;
export const atEnd = (left: number, max: number) => left >= max - SLACK;

/** The card whose start is closest to the scroll position. */
export function nearestIndex(lefts: readonly number[], left: number): number {
  let best = 0;
  for (let i = 1; i < lefts.length; i += 1) {
    if (Math.abs(lefts[i]! - left) < Math.abs(lefts[best]! - left)) best = i;
  }
  return best;
}

/** Where to scroll to show card `index` first; never past the end of the list. */
export function targetLeft(lefts: readonly number[], index: number, max: number): number {
  if (lefts.length === 0) return 0;
  const clamped = Math.min(Math.max(index, 0), lefts.length - 1);
  return Math.min(Math.max(lefts[clamped]!, 0), Math.max(max, 0));
}

/**
 * The last card a step can usefully reach: past it the list is already scrolled to its end, so a
 * further press would change the intended card without moving anything.
 */
export function lastReachable(lefts: readonly number[], max: number): number {
  const index = lefts.findIndex((left) => left >= max - SLACK);
  return index === -1 ? lefts.length - 1 : index;
}

/**
 * The card a step counts from when none is aimed at. At the end of the row the clamped position
 * can lie nearest to a card that is half hidden; counting from the first card fully in view
 * instead makes Previous bring back exactly the card before it.
 */
export function currentIndex(lefts: readonly number[], left: number, max: number): number {
  return atEnd(left, max) ? lastReachable(lefts, max) : nearestIndex(lefts, left);
}

export type SliderKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

/** The card a key or a button aims at, counted from the card already aimed at. */
export function stepIndex(
  from: number,
  move: SliderKey | 'prev' | 'next',
  lefts: readonly number[],
  max: number,
): number {
  const last = lastReachable(lefts, max);
  switch (move) {
    case 'Home':
      return 0;
    case 'End':
      return last;
    case 'ArrowLeft':
    case 'prev':
      return Math.max(Math.min(from, last) - 1, 0);
    case 'ArrowRight':
    case 'next':
      return Math.min(from + 1, last);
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

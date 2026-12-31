/**
 * The endless part of the invitation slider. After the first layout the row gets copies of its
 * cards on both sides; whenever it rests, or is about to move, it jumps by whole sets back to the
 * real cards. A copy looks exactly like its card, so the jump is never seen.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  cardAt,
  copiesNeeded,
  leftOf,
  nearestIndex,
  recentre,
  recentreGlide,
} from './slider-state';

const REDUCED = '(prefers-reduced-motion: reduce)';
/** Quiet time after which a scroll counts as finished. */
const SCROLL_END = 140;

/** A mouse press on the row: where it started and where the row was then. */
export interface Grip {
  x: number;
  left: number;
  lastX: number;
}

interface Loop {
  sets: number;
  /** Real cards. */
  count: number;
  lefts: number[];
  width: number;
  /** The scroll position as a fractional card index, so a resize can keep it. */
  pos: number;
  /** The card a button, key or drag release is gliding to; the scroll position lags behind. */
  aim: number | null;
  /** The aim for which `rest` has already tried one more glide. */
  retried: number | null;
  /** Fingers that went down on the row and are still down. */
  touches: Set<number>;
  grip: Grip | null;
  /** The width changed; more copies may be needed at the next rest. */
  dirty: boolean;
}

const copyOf = (i: number, { sets, count }: Loop) => i < sets * count || i >= (sets + 1) * count;

function measure(node: HTMLElement, loop: Loop) {
  const items = [...node.children];
  const first = items[0]?.getBoundingClientRect().left ?? 0;
  // Fractional: card widths above 900 px are not whole pixels, and offsetLeft would round them.
  loop.lefts = items.map((item) => item.getBoundingClientRect().left - first);
  loop.width = node.clientWidth;
}

/**
 * A copy shows a picture its card has already loaded: `loading="eager"` keeps the seam from
 * showing an empty frame. WebKit may still request the same URL more than once; that is not
 * something the row can prevent.
 */
function warm(node: HTMLElement, count: number) {
  const pictures = [...node.children].map((item) => item.querySelector('img'));
  const loaded = new Set<number>();
  pictures.forEach((img, i) => img?.complete && img.naturalWidth > 0 && loaded.add(i % count));
  pictures.forEach((img, i) => {
    if (img && loaded.has(i % count)) img.loading = 'eager';
  });
}

export function useLoop() {
  const list = useRef<HTMLUListElement>(null);
  const [sets, setSets] = useState(0);
  const ref = useRef<Loop>({
    sets: 0,
    count: 0,
    lefts: [],
    width: 0,
    pos: 0,
    aim: null,
    retried: null,
    touches: new Set(),
    grip: null,
    dirty: false,
  });
  /** A real card and its place before copies are added, so the row can stay where it was. */
  const anchor = useRef<{ card: Element; left: number } | null>(null);
  const quiet = useRef<ReturnType<typeof setTimeout>>(undefined);
  const frame = useRef(0);

  const grow = (node: HTMLElement) => {
    const loop = ref.current;
    const { lefts, count, width } = loop;
    const style = getComputedStyle(node);
    const needed = copiesNeeded({
      width,
      card: node.children[0]?.getBoundingClientRect().width ?? 0,
      edge: parseFloat(style.scrollPaddingLeft) || 0,
      period: count * ((lefts[1] ?? 0) - (lefts[0] ?? 0)),
      coarse: matchMedia('(pointer: coarse)').matches,
    });
    // Only ever more: fewer would move the real cards under a glide for no gain.
    if (needed <= loop.sets) return;
    const card = node.children[loop.sets * count]!;
    anchor.current = { card, left: card.getBoundingClientRect().left };
    setSets(needed);
  };

  /** Jump from card `from` by whole sets into the real set; returns where it landed. */
  const centre = (node: HTMLElement, from: number) => {
    const loop = ref.current;
    const by = recentre(from, loop.count, loop.sets);
    if (by === 0 || !loop.sets) return from;
    // Snapping would pull the row to a card between the jump and a glide that follows it.
    node.dataset.gliding = '';
    node.scrollLeft += loop.lefts[from + by]! - loop.lefts[from]!;
    loop.pos += by;
    // Read back, so WebKit starts a following smooth scroll from the new place.
    void node.scrollLeft;
    return from + by;
  };

  const dropAim = () => {
    const loop = ref.current;
    loop.aim = null;
    loop.retried = null;
  };

  const go = (index: number) => {
    const node = list.current;
    if (!node) return;
    const loop = ref.current;
    if (loop.aim !== index) loop.retried = null;
    loop.aim = index;
    // Off until the rest: the glide may start from a jump that sits between two cards.
    node.dataset.gliding = '';
    const smooth = !matchMedia(REDUCED).matches;
    node.scrollTo({ left: loop.lefts[index]!, behavior: smooth ? 'smooth' : 'auto' });
    rest();
  };

  /** The card to count a step or a press from; recentres the row when the aim has run ahead. */
  const here = () => {
    const node = list.current;
    const loop = ref.current;
    if (!node || !loop.sets) return null;
    const atScroll = nearestIndex(loop.lefts, node.scrollLeft);
    const shifted = recentreGlide(atScroll, loop.aim, loop.count, loop.sets);
    if (shifted.from !== atScroll) {
      node.dataset.gliding = '';
      node.scrollLeft += loop.lefts[shifted.from]! - loop.lefts[atScroll]!;
      loop.pos += shifted.from - atScroll;
      void node.scrollLeft;
    }
    if (loop.aim !== null) loop.aim = shifted.aim;
    const from = shifted.from;
    if (loop.aim !== null && from !== loop.aim) go(loop.aim);
    return loop.aim ?? from;
  };

  const settle = (node: HTMLElement) => {
    const loop = ref.current;
    loop.aim = null;
    loop.retried = null;
    centre(node, nearestIndex(loop.lefts, node.scrollLeft));
    delete node.dataset.gliding;
    if (loop.dirty) {
      loop.dirty = false;
      grow(node);
    }
  };

  /** At rest: quiet for a while, no finger or mouse on the row, and still for one more frame. */
  const rest = () => {
    clearTimeout(quiet.current);
    cancelAnimationFrame(frame.current);
    quiet.current = setTimeout(() => {
      const node = list.current;
      if (!node) return;
      const left = node.scrollLeft;
      frame.current = requestAnimationFrame(() => {
        const loop = ref.current;
        if (Math.abs(node.scrollLeft - left) > 1 || loop.touches.size || loop.grip) return;
        if ('dragging' in node.dataset) return;
        if (loop.aim !== null) {
          const at = nearestIndex(loop.lefts, node.scrollLeft);
          const shifted = recentreGlide(at, loop.aim, loop.count, loop.sets);
          if (shifted.from !== at) {
            node.dataset.gliding = '';
            node.scrollLeft += loop.lefts[shifted.from]! - loop.lefts[at]!;
            loop.pos += shifted.from - at;
            void node.scrollLeft;
          }
          const aim = shifted.aim ?? shifted.from;
          loop.aim = aim;
          const target = loop.lefts[aim]!;
          if (!loop.dirty && Math.abs(node.scrollLeft - target) <= 1) {
            settle(node);
            return;
          }
          if (Math.abs(node.scrollLeft - target) > 1) {
            if (loop.retried !== aim) {
              loop.retried = aim;
              go(aim);
              return;
            }
          }
        }
        settle(node);
      });
    }, SCROLL_END);
  };

  const onScroll = () => {
    const node = list.current;
    if (!node) return;
    const loop = ref.current;
    // After a width change the old lefts no longer fit; the resize keeps the place instead.
    if (node.clientWidth === loop.width) loop.pos = cardAt(loop.lefts, node.scrollLeft);
    rest();
  };

  // Copies are new on every change of `sets`: hide them, keep the row in place, fill the pictures.
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const loop = ref.current;
    const items = [...node.children];
    loop.sets = sets;
    loop.count = items.length / (2 * sets + 1);
    items.forEach((item, i) => {
      if (!copyOf(i, loop)) return;
      item.setAttribute('aria-hidden', 'true');
      item.setAttribute('inert', '');
      item.setAttribute('data-copy', '');
    });
    // Taken once, so running this twice (StrictMode) moves nothing.
    const was = anchor.current;
    anchor.current = null;
    if (was) node.scrollLeft += was.card.getBoundingClientRect().left - was.left;
    measure(node, loop);
    loop.pos = cardAt(loop.lefts, node.scrollLeft);
    warm(node, loop.count);
    if (sets === 0) grow(node);
  }, [list, sets]);

  useEffect(() => {
    const node = list.current;
    if (!node) return;
    const loop = ref.current;
    const resize = new ResizeObserver(() => {
      // Pictures loading change the height only; that moves no card.
      if (node.clientWidth === loop.width || !loop.sets) return;
      const aim = loop.aim;
      measure(node, loop);
      // Same card and fraction at the new width, before the browser paints.
      node.scrollLeft = leftOf(loop.lefts, loop.pos);
      loop.pos = cardAt(loop.lefts, node.scrollLeft);
      void node.scrollLeft;
      if (loop.grip) loop.grip.left = node.scrollLeft + loop.grip.lastX - loop.grip.x;
      if (aim !== null) {
        loop.aim = aim;
        go(aim);
      }
      loop.dirty = true;
      rest();
    });
    resize.observe(node);
    // Passive and on the document: a finger is watched, never stopped, also over an inert copy.
    const options = { capture: true, passive: true };
    const down = (event: TouchEvent) => {
      if (!node.contains(event.target as Node)) return;
      dropAim();
      for (const touch of event.changedTouches) loop.touches.add(touch.identifier);
    };
    const wheel = (event: WheelEvent) => {
      if (!node.contains(event.target as Node) || !event.deltaX) return;
      dropAim();
    };
    node.addEventListener('wheel', wheel, { passive: true });
    const up = (event: TouchEvent) => {
      let ours = false;
      for (const touch of event.changedTouches)
        ours = loop.touches.delete(touch.identifier) || ours;
      // A finger held still and lifted makes no scroll that would start the rest check.
      if (ours && !loop.touches.size) rest();
    };
    document.addEventListener('touchstart', down, options);
    document.addEventListener('touchend', up, options);
    document.addEventListener('touchcancel', up, options);
    const timer = quiet;
    const raf = frame;
    return () => {
      resize.disconnect();
      node.removeEventListener('wheel', wheel);
      document.removeEventListener('touchstart', down, options);
      document.removeEventListener('touchend', up, options);
      document.removeEventListener('touchcancel', up, options);
      clearTimeout(timer.current);
      cancelAnimationFrame(raf.current);
    };
    // The handlers read refs only; listeners are set up once per row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list]);

  const onLoad = () => {
    if (list.current) warm(list.current, ref.current.count);
  };

  /** The mouse press now on the row, which a resize has to keep under the hand. */
  const grab = (grip: Grip | null) => {
    ref.current.grip = grip;
  };
  const count = () => ref.current.count;
  const nearest = (left: number) => nearestIndex(ref.current.lefts, left);

  return { list, sets, go, here, rest, grab, dropAim, count, nearest, onScroll, onLoad };
}

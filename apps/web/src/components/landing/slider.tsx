'use client';

/**
 * One row of invitation cards. The list is a native scroller, so touch and trackpads swipe it as
 * they always do; this adds buttons, arrow keys and a mouse drag. Without the script the row
 * still scrolls and the buttons stay invisible.
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { buttonClass } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import css from './landing.module.css';
import {
  atEnd,
  atStart,
  currentIndex,
  dragMark,
  isSliderKey,
  nearestIndex,
  stepIndex,
  targetLeft,
  type DragMark,
  type SliderKey,
} from './slider-state';

const REDUCED = '(prefers-reduced-motion: reduce)';
/** A press that moves less than this is a click, not a drag. */
const DRAG_START = 4;
/** How far ahead a released drag is carried, in ms of its last speed. */
const CARRY = 180;
/** A hand that rested this long before letting go has no speed left. */
const REST = 80;
/** Snapping waits this long after a drag, so it does not cut the glide to the card short. */
const SETTLE = 500;
/** Quiet time after which a scroll counts as finished. */
const SCROLL_END = 140;

type Edges = { start: boolean; end: boolean };
type Move = SliderKey | 'prev' | 'next';

function measure(list: HTMLElement) {
  const items = [...list.children] as HTMLElement[];
  const first = items[0]?.offsetLeft ?? 0;
  return {
    lefts: items.map((item) => item.offsetLeft - first),
    max: list.scrollWidth - list.clientWidth,
  };
}

const edgesAt = (left: number, max: number): Edges => ({
  start: atStart(left),
  end: atEnd(left, max),
});

/** Scrolling to a card. The card aimed at is kept apart from the scroll position, which lags. */
function useSteps(list: RefObject<HTMLUListElement | null>) {
  const [edges, setEdges] = useState<Edges | null>(null);
  const aim = useRef<number | null>(null);
  const quiet = useRef<ReturnType<typeof setTimeout>>(undefined);

  const settle = (node: HTMLElement) => setEdges(edgesAt(node.scrollLeft, measure(node).max));

  const go = (index: number) => {
    const node = list.current;
    if (!node) return;
    const { lefts, max } = measure(node);
    const left = targetLeft(lefts, index, max);
    aim.current = index;
    // The buttons answer the press at once, not when the glide ends.
    setEdges(edgesAt(left, max));
    const smooth = !matchMedia(REDUCED).matches;
    node.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
  };

  const step = (move: Move) => {
    const node = list.current;
    if (!node) return;
    const { lefts, max } = measure(node);
    const from = aim.current ?? currentIndex(lefts, node.scrollLeft, max);
    go(stepIndex(from, move, lefts, max));
  };

  const onScroll = () => {
    clearTimeout(quiet.current);
    quiet.current = setTimeout(() => {
      aim.current = null;
      if (list.current) settle(list.current);
    }, SCROLL_END);
  };

  useMeasured(list, setEdges, quiet);
  return { edges, go, step, onScroll };
}

/** Edges after the first layout and every resize; clears the scroll timer on the way out. */
function useMeasured(
  list: RefObject<HTMLUListElement | null>,
  setEdges: (edges: Edges) => void,
  quiet: RefObject<ReturnType<typeof setTimeout> | undefined>,
) {
  useEffect(() => {
    const node = list.current;
    if (!node) return;
    // It also reports once on observe, which is the first measurement.
    const resize = new ResizeObserver(() => setEdges(edgesAt(node.scrollLeft, measure(node).max)));
    resize.observe(node);
    // The timer that is pending when the row goes away, not the one pending now.
    const timer = quiet;
    return () => {
      resize.disconnect();
      clearTimeout(timer.current);
    };
  }, [list, setEdges, quiet]);
}

interface Drag {
  x: number;
  left: number;
  moved: boolean;
  /** Last pointer position and time, for the speed at release. */
  lastX: number;
  lastT: number;
  speed: number;
}

/** The row stays under the hand; its speed is kept for the release. */
function follow(state: Drag, event: PointerEvent<HTMLUListElement>, mark: DragMark) {
  const node = event.currentTarget;
  const dx = event.clientX - state.x;
  if (!state.moved && Math.abs(dx) < DRAG_START) return;
  if (!state.moved) {
    state.moved = true;
    // Snapping would pull the row back to a card under the hand.
    mark.drag();
  }
  state.speed = (event.clientX - state.lastX) / Math.max(event.timeStamp - state.lastT, 1);
  state.lastX = event.clientX;
  state.lastT = event.timeStamp;
  node.scrollLeft = state.left - dx;
}

/** A mouse drags the row like a hand would; touch keeps the browser's own swipe. */
function useMouseDrag(list: RefObject<HTMLUListElement | null>, go: (index: number) => void) {
  const drag = useRef<Drag | null>(null);
  const [mark] = useState(() =>
    dragMark((on) => {
      const node = list.current;
      if (!node) return;
      if (on) node.dataset.dragging = '';
      else delete node.dataset.dragging;
    }, SETTLE),
  );

  useEffect(() => {
    const node = list.current;
    return () => {
      mark.dispose();
      // The ref is already empty when the row goes away.
      if (node) delete node.dataset.dragging;
    };
  }, [list, mark]);

  const onPointerDown = (event: PointerEvent<HTMLUListElement>) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    const node = event.currentTarget;
    // No text selection and no picture dragged out of the page.
    event.preventDefault();
    mark.press();
    const { clientX: x, timeStamp: t } = event;
    drag.current = { x, left: node.scrollLeft, moved: false, lastX: x, lastT: t, speed: 0 };
    node.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLUListElement>) => {
    if (drag.current) follow(drag.current, event, mark);
  };

  const onPointerEnd = (event: PointerEvent<HTMLUListElement>) => {
    const state = drag.current;
    drag.current = null;
    // Every end lets the mark go, a still press included; only a drag scrolls on to a card.
    if (!mark.release() || !state) return;
    const node = event.currentTarget;
    const { lefts } = measure(node);
    const speed = event.timeStamp - state.lastT > REST ? 0 : state.speed;
    go(nearestIndex(lefts, node.scrollLeft - speed * CARRY));
  };

  return { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd };
}

function Arrow({
  controls,
  label,
  off,
  dir,
  onPress,
}: {
  controls: string;
  label: string;
  off: boolean;
  dir: 'prev' | 'next';
  onPress: () => void;
}) {
  const Icon = dir === 'prev' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      className={cx(buttonClass({ variant: 'secondary', size: 'md' }), css.arrow)}
      aria-controls={controls}
      aria-label={label}
      // Not `disabled`: the focus stays on the button at the end of the row.
      aria-disabled={off}
      onClick={off ? undefined : onPress}
    >
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}

interface SliderProps {
  id: string;
  label: string;
  /** Labels of the two buttons. */
  prev: string;
  next: string;
  children: ReactNode;
}

export function Slider({ id, label, prev, next, children }: SliderProps) {
  const list = useRef<HTMLUListElement>(null);
  const { edges, go, step, onScroll } = useSteps(list);
  const mouse = useMouseDrag(list, go);
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (!isSliderKey(event.key)) return;
    event.preventDefault();
    step(event.key);
  };
  return (
    <div className={css.slider}>
      <ul
        ref={list}
        id={id}
        className={css.shelf}
        // A scroller has to take the focus to be scrolled from the keyboard.
        tabIndex={0}
        aria-label={label}
        onKeyDown={onKeyDown}
        onScroll={onScroll}
        onDragStart={(event) => event.preventDefault()}
        {...mouse}
      >
        {children}
      </ul>
      {/* Present before the script too, invisible, so the page does not move when it arrives. */}
      <div className={cx(css.wrap, 'flex justify-end gap-2', !edges && 'invisible')}>
        {(['prev', 'next'] as const).map((dir) => (
          <Arrow
            key={dir}
            controls={id}
            label={dir === 'prev' ? prev : next}
            dir={dir}
            off={edges ? edges[dir === 'prev' ? 'start' : 'end'] : true}
            onPress={() => step(dir)}
          />
        ))}
      </div>
    </div>
  );
}

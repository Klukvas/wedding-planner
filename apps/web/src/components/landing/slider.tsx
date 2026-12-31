'use client';

/**
 * One row of invitation cards. The list is a native scroller, so touch and trackpads swipe it as
 * they always do; this adds buttons, arrow keys and a mouse drag, and makes the row endless: after
 * the last card comes the first. Without the script the row scrolls as a plain list of the real
 * cards and the buttons stay invisible. Home and End go to the first and the last design.
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { buttonClass } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import css from './landing.module.css';
import { InCopy } from './own-card';
import { useLoop, type Grip } from './slider-loop';
import { dragMark, isSliderKey, stepTarget, type DragMark, type SliderKey } from './slider-state';

/** A press that moves less than this is a click, not a drag. */
const DRAG_START = 4;
/** How far ahead a released drag is carried, in ms of its last speed. */
const CARRY = 180;
/** A hand that rested this long before letting go has no speed left. */
const REST = 80;
/** Snapping waits this long after a drag, so it does not cut the glide to the card short. */
const SETTLE = 500;
/** A press here is for typing or pressing, not for dragging the row. */
const CONTROLS = 'input, label, button, select, textarea';

type Move = SliderKey | 'prev' | 'next';
type Steps = ReturnType<typeof useLoop>;

interface Drag extends Grip {
  moved: boolean;
  /** Last pointer time and speed, for the release. */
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
function useMouseDrag(steps: Steps) {
  const { list, go, here, rest, grab, dropAim, nearest } = steps;
  const drag = useRef<Drag | null>(null);
  const [mark] = useState(() =>
    dragMark((on) => {
      const node = list.current;
      if (!node) return;
      if (on) node.dataset.dragging = '';
      else delete node.dataset.dragging;
      // A drag that ends without scrolling any more still has to come to rest.
      if (!on) rest();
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
    if ((event.target as Element).closest(CONTROLS)) return;
    const node = event.currentTarget;
    // No text selection and no picture dragged out of the page.
    event.preventDefault();
    mark.press();
    dropAim();
    // From the real set, so a drag either way has copies ahead of it.
    here();
    const { clientX: x, timeStamp: t } = event;
    const state: Drag = { x, left: node.scrollLeft, moved: false, lastX: x, lastT: t, speed: 0 };
    drag.current = state;
    grab(state);
    node.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLUListElement>) => {
    if (drag.current) follow(drag.current, event, mark);
  };

  const onPointerEnd = (event: PointerEvent<HTMLUListElement>) => {
    const state = drag.current;
    drag.current = null;
    grab(null);
    rest();
    // Every end lets the mark go, a still press included; only a drag scrolls on to a card.
    if (!mark.release() || !state) return;
    const node = event.currentTarget;
    const speed = event.timeStamp - state.lastT > REST ? 0 : state.speed;
    // The nearest card is one of the cards there are, copies included.
    go(nearest(node.scrollLeft - speed * CARRY));
  };

  return { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd };
}

function Arrow({
  controls,
  label,
  dir,
  onPress,
}: {
  controls: string;
  label: string;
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
      onClick={onPress}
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
  /** The cards, each one `<li>`. */
  children: ReactNode;
}

export function Slider({ id, label, prev, next, children }: SliderProps) {
  const steps = useLoop();
  const { list, sets, go, here, count, onScroll, onLoad } = steps;
  const mouse = useMouseDrag(steps);
  const step = (move: Move) => {
    const from = here();
    if (from !== null) go(stepTarget(from, move, count()));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    // Arrows inside a field move its cursor; the row answers only when it has the focus itself.
    if (event.target !== event.currentTarget || !isSliderKey(event.key)) return;
    event.preventDefault();
    step(event.key);
  };
  // Copies only after the first layout: the server and a page without the script show the real
  // cards alone. The real set keeps its key, so React never remounts it.
  // A copy of the own card has to know it is one: it must be no second form.
  const copies = (side: string) =>
    Array.from({ length: sets }, (_, i) => (
      <InCopy.Provider key={side + i} value>
        {children}
      </InCopy.Provider>
    ));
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
        onLoadCapture={onLoad}
        onDragStart={(event) => event.preventDefault()}
        {...mouse}
      >
        {[
          ...copies('before').reverse(),
          <Fragment key="real">{children}</Fragment>,
          ...copies('after'),
        ]}
      </ul>
      {/* Present before the script too, invisible, so the page does not move when it arrives. */}
      <div className={cx(css.wrap, 'flex justify-end gap-2', !sets && 'invisible')}>
        {(['prev', 'next'] as const).map((dir) => (
          <Arrow
            key={dir}
            controls={id}
            label={dir === 'prev' ? prev : next}
            dir={dir}
            onPress={() => step(dir)}
          />
        ))}
      </div>
    </div>
  );
}

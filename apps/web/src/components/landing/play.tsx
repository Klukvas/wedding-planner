'use client';

/**
 * Plays a server-rendered landing animation once it is in view. The children are complete as
 * rendered; this only sets `data-state` / `data-paused` on their wrapper, which their CSS reads.
 * Without `labels` there is no button, for motions short enough not to need one.
 */
import { Pause, Play as PlayIcon, RotateCcw } from 'lucide-react';
import { useEffect, useReducer, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import {
  buttonLabel,
  INITIAL,
  playReducer,
  stageAttributes,
  type ButtonLabel,
  type PlayEvent,
  type Position,
} from './play-state';

const REDUCED = '(prefers-reduced-motion: reduce)';
/** Share of the piece that has to be on screen before it starts. */
const ENTER = 0.35;
const ICONS = { pause: Pause, resume: PlayIcon, replay: RotateCcw } as const;

function positionOf(element: Element): Position {
  const { top, bottom } = element.getBoundingClientRect();
  if (top >= window.innerHeight) return 'below';
  return bottom <= 0 ? 'above' : 'inView';
}

/** The browser side: what is on screen, the motion setting and the end of the animation. */
function useStage(element: { current: HTMLElement | null }, dispatch: (e: PlayEvent) => void) {
  useEffect(() => {
    const root = element.current;
    if (!root) return;
    const media = matchMedia(REDUCED);
    dispatch({ type: 'hydrated', position: positionOf(root), reduced: media.matches });
    const onMotion = (event: MediaQueryListEvent) =>
      dispatch({ type: 'motionChanged', reduced: event.matches });
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry && entry.intersectionRatio >= ENTER) dispatch({ type: 'entered' });
        else if (entry && !entry.isIntersecting) dispatch({ type: 'left' });
      },
      { threshold: [0, ENTER] },
    );
    // One element lasts exactly as long as the whole piece; a cancelled run counts as finished.
    const onEnd = (event: AnimationEvent) => {
      if (event.target instanceof Element && event.target.hasAttribute('data-clock')) {
        dispatch({ type: 'ended' });
      }
    };
    media.addEventListener('change', onMotion);
    observer.observe(root);
    root.addEventListener('animationend', onEnd);
    root.addEventListener('animationcancel', onEnd);
    return () => {
      media.removeEventListener('change', onMotion);
      observer.disconnect();
      root.removeEventListener('animationend', onEnd);
      root.removeEventListener('animationcancel', onEnd);
    };
  }, [element, dispatch]);
}

export function Play({
  children,
  labels,
  aside,
  className,
}: {
  children: ReactNode;
  labels?: Record<ButtonLabel, string>;
  /** Shown left of the button, e.g. a legend. */
  aside?: ReactNode;
  className?: string;
}) {
  const [state, dispatch] = useReducer(playReducer, INITIAL);
  const root = useRef<HTMLDivElement>(null);
  useStage(root, dispatch);
  const label = buttonLabel(state);
  return (
    <div ref={root} className={className}>
      <div key={state.run} {...stageAttributes(state)}>
        {children}
      </div>
      {labels ? (
        <div className="mt-3 flex min-h-11 items-center justify-between gap-4">
          <div className="min-w-0">{aside}</div>
          {/* Rendered before the script too, invisible, so nothing moves when it arrives. */}
          <Button
            variant="quiet"
            size="sm"
            icon={ICONS[label ?? 'pause']}
            // Paper shows the finished plan, so there is nothing to pause or replay.
            className={cx('print:hidden', !label && 'invisible')}
            onClick={() => dispatch({ type: 'toggle' })}
          >
            <span className="grid">
              {(['pause', 'resume', 'replay'] as const).map((key) => (
                <span
                  key={key}
                  className={cx('col-start-1 row-start-1', key !== label && 'invisible')}
                >
                  {labels[key]}
                </span>
              ))}
            </span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

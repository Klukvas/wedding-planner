/**
 * When a landing animation plays: a pure reducer, so every transition is unit tested. The page is
 * rendered finished; motion is only ever armed while the piece is still below the screen, so
 * nobody sees a finished picture turn empty.
 */

/**
 * idle: as rendered on the server, finished; nothing is known yet.
 * ready: armed at its first frame, waiting to come into view.
 * play: running (or paused by the person or by leaving the screen).
 * done: finished, can be replayed.
 * still: reduced motion; finished and without controls.
 */
export type Phase = 'idle' | 'ready' | 'play' | 'done' | 'still';

export interface PlayState {
  phase: Phase;
  visible: boolean;
  /** Paused with the button. */
  held: boolean;
  /** Bumped on replay, so the animated subtree starts again from its first frame. */
  run: number;
}

/** Where the piece was when the script started. */
export type Position = 'below' | 'inView' | 'above';

export type PlayEvent =
  | { type: 'hydrated'; position: Position; reduced: boolean }
  | { type: 'entered' }
  | { type: 'left' }
  | { type: 'toggle' }
  | { type: 'replay' }
  | { type: 'ended' }
  | { type: 'motionChanged'; reduced: boolean };

export const INITIAL: PlayState = { phase: 'idle', visible: false, held: false, run: 0 };

const replay = (state: PlayState): PlayState => ({
  ...state,
  phase: state.visible ? 'play' : 'ready',
  held: false,
  run: state.run + 1,
});

export function playReducer(state: PlayState, event: PlayEvent): PlayState {
  switch (event.type) {
    case 'hydrated':
      if (state.phase !== 'idle') return state;
      if (event.reduced) return { ...state, phase: 'still' };
      return { ...state, phase: event.position === 'below' ? 'ready' : 'done' };
    case 'entered':
      return {
        ...state,
        visible: true,
        phase: state.phase === 'ready' ? 'play' : state.phase,
      };
    case 'left':
      return { ...state, visible: false };
    case 'toggle':
      if (state.phase === 'done') return replay(state);
      if (state.phase === 'ready' || state.phase === 'play') return { ...state, held: !state.held };
      return state;
    case 'replay':
      return state.phase === 'done' || state.phase === 'play' ? replay(state) : state;
    case 'ended':
      return state.phase === 'play' || state.phase === 'ready'
        ? { ...state, phase: 'done', held: false }
        : state;
    case 'motionChanged':
      if (event.reduced) return { ...state, phase: 'still', held: false };
      return state.phase === 'still' ? { ...state, phase: 'done' } : state;
  }
}

/** Attributes for the element that holds the animation; finished states carry none. */
export function stageAttributes(state: PlayState): {
  'data-state'?: 'run';
  'data-paused'?: '';
} {
  if (state.phase !== 'ready' && state.phase !== 'play') return {};
  const running = state.phase === 'play' && state.visible && !state.held;
  return running ? { 'data-state': 'run' } : { 'data-state': 'run', 'data-paused': '' };
}

export type ButtonLabel = 'pause' | 'resume' | 'replay';

/** The one button's label, or null while it must stay invisible (before the script, or still). */
export function buttonLabel(state: PlayState): ButtonLabel | null {
  if (state.phase === 'idle' || state.phase === 'still') return null;
  if (state.phase === 'done') return 'replay';
  return state.held ? 'resume' : 'pause';
}

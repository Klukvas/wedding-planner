import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElementDto } from '@wp/core/contracts/floor';
import { handleLayout, handlePoints } from '../src/lib/floor/handles';
import { Gestures } from '../src/components/seating/canvas/gestures';
import { createUiStore } from '../src/lib/floor/ui-store';

// The tests of this project have no '@/' alias, so what the gestures run is named here.
vi.mock('@/lib/floor/handles', () => import('../src/lib/floor/handles'));
vi.mock('@/lib/floor/pick', () => import('../src/lib/floor/pick'));
vi.mock('@/lib/floor/view', () => import('../src/lib/floor/view'));

const table = {
  id: 't1',
  type: 'round',
  x: 200,
  y: 200,
  w: 180,
  h: 180,
  rotation: 0,
  seatCount: 8,
  shapeParams: {},
  locked: false,
  zIndex: 1,
  revision: 1,
} as unknown as ElementDto;

/** Frames run only when the test says so. */
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
const runFrame = () => {
  const due = [...frames.values()];
  frames.clear();
  for (const callback of due) callback(0);
};

function setup() {
  const listeners = new Map<string, (event: unknown) => void>();
  const box = { left: 0, top: 0 };
  const surface = {
    style: {},
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    removeEventListener: () => undefined,
    getBoundingClientRect: () => box,
    setPointerCapture: () => undefined,
    releasePointerCapture: () => undefined,
    focus: () => undefined,
  };
  const painter = {
    view: { scale: 1, x: 0, y: 0 },
    scene: {
      elements: [table],
      occupancy: new Map(),
      plan: { widthCm: 1000, heightCm: 1000, gridCm: 10 },
    },
    drag: null as { elements: ElementDto[] } | null,
    marks: {},
    coarse: false,
  };
  const engine = { commitGesture: vi.fn() };
  const lifted = { draw: vi.fn(), follow: vi.fn(), update: vi.fn(), clear: vi.fn() };
  const hooks = {
    canBuild: () => true,
    canSeat: () => true,
    repaint: vi.fn(),
    paintTop: vi.fn(),
    follow: vi.fn(),
    hover: vi.fn(),
    viewSettled: vi.fn(),
    guestAt: () => null,
  };
  const ui = createUiStore();
  ui.setState({ snap: false });
  const gestures = new Gestures(
    surface as never,
    painter as never,
    engine as never,
    ui,
    lifted as never,
    hooks as never,
  );
  const send = (type: string, x: number, y: number, button = 0) =>
    listeners.get(type)!({
      pointerId: 1,
      pointerType: 'mouse',
      button,
      clientX: x,
      clientY: y,
      shiftKey: false,
      altKey: false,
    });
  return { box, gestures, painter, engine, lifted, hooks, ui, send };
}

/** Picks the table up by its middle. */
function lift(t: ReturnType<typeof setup>) {
  t.send('pointerdown', 200, 200);
  t.send('pointermove', 210, 200);
  expect(t.painter.drag).not.toBeNull();
}

const committed = (t: ReturnType<typeof setup>) => {
  const [, after] = t.engine.commitGesture.mock.calls[0] as [ElementDto[], ElementDto[]];
  return after.map(({ x, y }) => ({ x, y }));
};

describe('pointer movement and frames', () => {
  beforeEach(() => {
    frames.clear();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(nextFrame, callback);
      return nextFrame++;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows several movements within one frame once, at the latest place', () => {
    const t = setup();
    lift(t);
    for (const x of [230, 260, 290]) t.send('pointermove', x, 240);
    expect(t.lifted.follow).not.toHaveBeenCalled();
    runFrame();
    expect(t.lifted.follow).toHaveBeenCalledExactlyOnceWith({ x: 90, y: 40 });
  });

  it('loses nothing when the pointer is released before the frame', () => {
    const t = setup();
    lift(t);
    t.send('pointermove', 300, 250);
    t.send('pointerup', 300, 250);
    expect(committed(t)).toEqual([{ x: 300, y: 250 }]);
    t.lifted.follow.mockClear();
    runFrame();
    expect(t.lifted.follow).not.toHaveBeenCalled();
  });

  it('measures the surface again when a banner moves it before the frame and before release', () => {
    const t = setup();
    lift(t);
    t.send('pointermove', 300, 250);
    t.box.top = 40;
    runFrame();
    expect(t.lifted.follow).toHaveBeenLastCalledWith({ x: 100, y: 10 });
    t.box.top = 60;
    t.painter.view.y = -30;
    t.send('pointerup', 300, 250);
    expect(committed(t)).toEqual([{ x: 300, y: 220 }]);
  });

  it('forgets a movement not yet shown when the drag is abandoned', () => {
    const t = setup();
    lift(t);
    t.send('pointermove', 300, 250);
    expect(t.gestures.abort()).toBe(true);
    runFrame();
    expect(t.lifted.follow).not.toHaveBeenCalled();
    t.send('pointerup', 300, 250);
    expect(t.engine.commitGesture).not.toHaveBeenCalled();
  });

  it.each(['resize', 'rotate'] as const)(
    'holds the table from the first movement of a %s',
    (kind) => {
      const t = setup();
      t.ui.setState({ selection: ['t1'] });
      const { pad, stem } = handleLayout(false);
      const at = handlePoints(table, stem, pad)[kind === 'resize' ? 'se' : 'rotate'];
      t.send('pointerdown', at.x, at.y);
      expect(t.gestures.busy).toBe(false);
      t.send('pointermove', 320, 320);
      // Before any frame: a Delete pressed now has to find the table in the hand.
      expect(t.gestures.busy).toBe(true);
    },
  );

  it('pans once a frame', () => {
    const t = setup();
    t.send('pointerdown', 600, 600, 1);
    t.send('pointermove', 610, 600);
    t.send('pointermove', 640, 620);
    runFrame();
    expect(t.hooks.follow).toHaveBeenCalledTimes(1);
    expect(t.painter.view).toEqual({ scale: 1, x: 40, y: 20 });
    t.gestures.destroy();
  });
});

/**
 * The buttons of the hall shape dialog: what a click adds, when it can add nothing, and that the
 * buttons never cover the hall or each other.
 */
import { hallShape, type HallPart, type HallSize } from '@wp/core/floor';
import { describe, expect, it } from 'vitest';
import {
  GUTTER,
  miniLayout,
  spotCentres,
  spotInDirection,
  spread,
  SPOT_SIZE,
} from '../src/components/seating/hall-shape/layout.js';
import { fitOf, limitOf, spotsOf, type Spot } from '../src/components/seating/hall-shape/spots.js';

const HALL: HallSize = { widthCm: 2000, heightCm: 1400 };
const partOf = (spots: Spot[], id: string) => spots.find((s) => s.id === id)?.part ?? null;

describe('what the buttons add', () => {
  it('cuts 3 × 3 m, or a quarter of the shorter wall in a small room', () => {
    expect(partOf(spotsOf(HALL), 'corner:nw')).toEqual({
      kind: 'cut',
      corner: 'nw',
      w: 300,
      h: 300,
    });
    const small = { widthCm: 800, heightCm: 600 };
    expect(partOf(spotsOf(small), 'corner:se')).toEqual({
      kind: 'cut',
      corner: 'se',
      w: 150,
      h: 150,
    });
  });

  it('adds a 4 × 3 m alcove at the start, middle and end of the free wall', () => {
    const spots = spotsOf(HALL);
    expect(partOf(spots, 'top:start')).toEqual({
      kind: 'annex',
      side: 'top',
      offset: 0,
      length: 400,
      depth: 280,
    });
    expect(partOf(spots, 'top:middle')).toMatchObject({ offset: 800, length: 400 });
    expect(partOf(spots, 'top:end')).toMatchObject({ offset: 1600, length: 400 });
    expect(partOf(spots, 'left:start')).toMatchObject({ side: 'left', length: 400, depth: 300 });
  });

  it('starts an alcove after a cut on the same wall', () => {
    const parts: HallPart[] = [{ kind: 'cut', corner: 'nw', w: 300, h: 300 }];
    expect(partOf(spotsOf({ ...HALL, parts }), 'top:start')).toMatchObject({ offset: 300 });
    expect(partOf(spotsOf({ ...HALL, parts }), 'left:start')).toMatchObject({ offset: 300 });
  });

  it('takes nothing a second time: a cut corner, or the place of an alcove', () => {
    const parts: HallPart[] = [
      { kind: 'cut', corner: 'ne', w: 300, h: 300 },
      { kind: 'annex', side: 'bottom', offset: 0, length: 400, depth: 200 },
    ];
    const spots = spotsOf({ ...HALL, parts });
    expect(partOf(spots, 'corner:ne')).toBeNull();
    expect(partOf(spots, 'bottom:start')).toBeNull();
    expect(partOf(spots, 'bottom:end')).not.toBeNull();
  });

  it('adds no alcove to a wall an alcove already fills', () => {
    const parts: HallPart[] = [
      { kind: 'annex', side: 'left', offset: 0, length: 1400, depth: 200 },
    ];
    const spots = spotsOf({ ...HALL, parts });
    for (const place of ['start', 'middle', 'end'])
      expect(partOf(spots, `left:${place}`)).toBeNull();
    expect(partOf(spots, 'right:middle')).not.toBeNull();
  });

  it('adds nothing once the list is full', () => {
    const annex = (offset: number): HallPart => ({
      kind: 'annex',
      side: 'top',
      offset,
      length: 100,
      depth: 100,
    });
    const parts = Array.from({ length: 8 }, (_, i) => annex(i * 150));
    expect(limitOf(parts)).toBe('annexes');
    const spots = spotsOf({ widthCm: 2000, heightCm: 1000, parts });
    expect(spots.filter((s) => s.kind === 'wall' && s.part)).toEqual([]);
    expect(spots.filter((s) => s.kind === 'corner' && s.part)).toHaveLength(4);
  });

  it('is always sixteen buttons, clockwise from the top left corner', () => {
    const ids = spotsOf(HALL).map((s) => s.id);
    expect(ids).toHaveLength(16);
    expect(ids.slice(0, 5)).toEqual([
      'corner:nw',
      'top:start',
      'top:middle',
      'top:end',
      'corner:ne',
    ]);
    expect(ids.slice(9, 12)).toEqual(['bottom:end', 'bottom:middle', 'bottom:start']);
  });
});

describe('why a button can add nothing', () => {
  const blockedOf = (spots: Spot[], id: string) => spots.find((s) => s.id === id)?.blocked;

  it('names the reason: a cut corner, a taken place, a wall with no room', () => {
    const parts: HallPart[] = [
      { kind: 'cut', corner: 'ne', w: 300, h: 300 },
      { kind: 'annex', side: 'bottom', offset: 0, length: 400, depth: 200 },
    ];
    const spots = spotsOf({ ...HALL, parts });
    expect(blockedOf(spots, 'corner:ne')).toBe('cornerCut');
    expect(blockedOf(spots, 'bottom:start')).toBe('wallTaken');
    expect(blockedOf(spots, 'bottom:end')).toBeNull();
    // Cuts always leave a metre of wall, so only a wall shorter than an alcove has no room.
    const narrow = spotsOf({ widthCm: 80, heightCm: 1000 });
    expect(blockedOf(narrow, 'top:middle')).toBe('wallNoRoom');
    expect(blockedOf(narrow, 'left:middle')).toBeNull();
  });

  it('names the limit once the list is full', () => {
    const annexes = Array.from({ length: 8 }, (_, i): HallPart => ({
      kind: 'annex',
      side: 'top',
      offset: i * 150,
      length: 100,
      depth: 100,
    }));
    const spots = spotsOf({ widthCm: 2000, heightCm: 1000, parts: annexes });
    expect(blockedOf(spots, 'left:middle')).toBe('annexes');
    const full: HallPart[] = [
      ...annexes,
      { kind: 'cut', corner: 'nw', w: 100, h: 100 },
      { kind: 'cut', corner: 'ne', w: 100, h: 100 },
      { kind: 'cut', corner: 'se', w: 100, h: 100 },
      { kind: 'cut', corner: 'sw', w: 100, h: 100 },
    ];
    expect(spotsOf({ widthCm: 2000, heightCm: 1000, parts: full }).map((s) => s.blocked)).toEqual(
      Array(16).fill('parts'),
    );
  });

  it('offers a part exactly where nothing blocks it', () => {
    for (const spot of spotsOf(HALL)) expect(spot.blocked === null).toBe(spot.part !== null);
  });
});

describe('the arrow keys among the buttons', () => {
  const hall = { widthCm: 2000, heightCm: 1400 };
  const shape = hallShape(hall);
  const centres = spotCentres(spotsOf(hall, shape), miniLayout(shape.box, 400), hall);
  const go = (from: string, key: string) => spotInDirection(centres, from, key);

  it('move the way the arrow points on screen, on every wall', () => {
    expect(go('bottom:start', 'ArrowRight')).toBe('bottom:middle');
    expect(go('bottom:middle', 'ArrowLeft')).toBe('bottom:start');
    expect(go('left:start', 'ArrowDown')).toBe('left:middle');
    expect(go('left:end', 'ArrowUp')).toBe('left:middle');
    expect(go('top:start', 'ArrowRight')).toBe('top:middle');
    expect(go('right:middle', 'ArrowDown')).toBe('right:end');
  });

  it('turn a corner onto the next wall', () => {
    expect(go('corner:sw', 'ArrowRight')).toBe('bottom:start');
    expect(go('corner:sw', 'ArrowUp')).toBe('left:end');
    expect(go('corner:ne', 'ArrowDown')).toBe('right:start');
  });

  it('go nowhere past the edge, or on another key', () => {
    expect(go('corner:nw', 'ArrowUp')).toBeNull();
    expect(go('corner:nw', 'ArrowLeft')).toBeNull();
    expect(go('top:middle', 'Enter')).toBeNull();
  });
});

describe('how a stored part ends up in the hall', () => {
  it('tells a part that fits from a clamped and a dropped one', () => {
    const parts: HallPart[] = [
      { kind: 'cut', corner: 'nw', w: 300, h: 300 },
      { kind: 'cut', corner: 'ne', w: 5000, h: 300 },
      { kind: 'annex', side: 'top', offset: 0, length: 300, depth: 100 },
    ];
    const hall = { ...HALL, parts };
    const shape = hallShape(hall);
    expect(fitOf(shape, parts, 0).status).not.toBe('dropped');
    expect(fitOf(shape, parts, 1)).toMatchObject({ status: 'clamped', part: { corner: 'ne' } });
    // The top wall is all cut away, so the alcove has nowhere to go.
    expect(fitOf(shape, parts, 2)).toEqual({ status: 'dropped' });
  });
});

describe('the mini-plan', () => {
  const overlap = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.abs(a.x - b.x) < SPOT_SIZE && Math.abs(a.y - b.y) < SPOT_SIZE;

  it.each([
    ['a phone-wide dialog, long hall', 248, { widthCm: 2000, heightCm: 300 }],
    ['a laptop dialog, tall hall', 330, { widthCm: 400, heightCm: 3000 }],
    ['a laptop dialog, square hall', 330, { widthCm: 1200, heightCm: 1200 }],
  ])('keeps every button apart and off the hall: %s', (_, width, hall) => {
    const shape = hallShape(hall);
    const layout = miniLayout(shape.box, width);
    const centres = [...spotCentres(spotsOf(hall, shape), layout, hall).values()];
    expect(centres).toHaveLength(16);
    centres.forEach((a, i) =>
      centres.slice(i + 1).forEach((b) => expect(overlap(a, b)).toBe(false)),
    );
    const { drawn } = layout;
    for (const c of centres) {
      const clear =
        c.x + SPOT_SIZE / 2 <= drawn.left ||
        c.x - SPOT_SIZE / 2 >= drawn.right ||
        c.y + SPOT_SIZE / 2 <= drawn.top ||
        c.y - SPOT_SIZE / 2 >= drawn.bottom;
      expect(clear).toBe(true);
      expect(c.x - SPOT_SIZE / 2).toBeGreaterThanOrEqual(0);
      expect(c.x + SPOT_SIZE / 2).toBeLessThanOrEqual(width);
      expect(c.y - SPOT_SIZE / 2).toBeGreaterThanOrEqual(0);
      expect(c.y + SPOT_SIZE / 2).toBeLessThanOrEqual(layout.height);
    }
    expect(layout.height).toBeGreaterThan(2 * GUTTER);
  });

  it('spreads crowded buttons a touch target apart within their row', () => {
    expect(spread([100, 100, 100], 0, 400)).toEqual([100, 148, 196]);
    expect(spread([390, 395, 400], 0, 400)).toEqual([304, 352, 400]);
  });
});

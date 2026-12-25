import { describe, expect, it } from 'vitest';
import { patchPlanSchema } from '../src/contracts/floor.js';
import { createHallSchema, updateHallSchema } from '../src/contracts/halls.js';
import {
  boxInHall,
  createSnapIndex,
  HALL_LIMITS,
  hallPartsSchema,
  hallShape,
  outOfHall,
  pointInHall,
  readHallParts,
  snapMove,
  wallsOf,
  type Box,
  type HallPart,
  type PlacedElement,
  type Point,
} from '../src/floor/index.js';
import { placePlanLabels, planBox, planLabelSizes } from '../src/print/plan-labels.js';

const W = 1000;
const H = 800;
const cut = (corner: 'nw' | 'ne' | 'se' | 'sw', w: number, h: number): HallPart => ({
  kind: 'cut',
  corner,
  w,
  h,
});
const annex = (
  side: 'top' | 'right' | 'bottom' | 'left',
  offset: number,
  length: number,
  depth: number,
): HallPart => ({ kind: 'annex', side, offset, length, depth });
const shapeOf = (parts: HallPart[], widthCm = W, heightCm = H) =>
  hallShape({ widthCm, heightCm, parts });
const box = (minX: number, minY: number, maxX: number, maxY: number): Box => ({
  minX,
  minY,
  maxX,
  maxY,
});

/** Shoelace sum; positive is clockwise on screen (y down). */
const signedArea = (outline: readonly Point[]) =>
  outline.reduce((sum, a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    return sum + (a.x * b.y - b.x * a.y);
  }, 0) / 2;

function expectCleanOutline(outline: readonly Point[]) {
  expect(outline.length).toBeGreaterThanOrEqual(4);
  outline.forEach((cur, i) => {
    const prev = outline[(i - 1 + outline.length) % outline.length]!;
    const next = outline[(i + 1) % outline.length]!;
    // Axis-aligned edges, and every vertex is a real turn.
    expect(cur.x === next.x || cur.y === next.y).toBe(true);
    const cross = (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
    expect(cross).not.toBe(0);
  });
  expect(signedArea(outline)).toBeGreaterThan(0);
}

describe('hall shape normalization', () => {
  it('is the plain room without parts', () => {
    for (const parts of [undefined, []]) {
      const shape = hallShape({ widthCm: W, heightCm: H, parts });
      expect(shape.outline).toEqual([
        { x: 0, y: 0 },
        { x: W, y: 0 },
        { x: W, y: H },
        { x: 0, y: H },
      ]);
      expect(shape.box).toEqual(box(0, 0, W, H));
      expect([shape.voids, shape.outside, shape.parts, shape.dropped]).toEqual([[], [], [], []]);
      expect(shape.isRectangle).toBe(true);
    }
  });

  it('cuts each corner', () => {
    const voids = {
      nw: box(0, 0, 300, 200),
      ne: box(700, 0, 1000, 200),
      se: box(700, 600, 1000, 800),
      sw: box(0, 600, 300, 800),
    };
    for (const corner of ['nw', 'ne', 'se', 'sw'] as const) {
      const shape = shapeOf([cut(corner, 300, 200)]);
      expect(shape.voids).toEqual([voids[corner]]);
      expect(shape.outside).toEqual([voids[corner]]);
      expect(shape.outline).toHaveLength(6);
      expect(signedArea(shape.outline)).toBe(W * H - 300 * 200);
      expect(shape.isRectangle).toBe(false);
      expectCleanOutline(shape.outline);
    }
    expect(shapeOf([cut('nw', 300, 200)]).outline[0]).toEqual({ x: 300, y: 0 });
  });

  it('scales two cuts on one wall to leave a metre between them', () => {
    const shape = shapeOf([cut('nw', 600, 200), cut('ne', 600, 250)]);
    expect(shape.parts).toEqual([cut('nw', 450, 200), cut('ne', 450, 250)]);
    const left = shapeOf([cut('nw', 200, 500), cut('sw', 200, 400)]);
    // 700 cm of wall for 900 cm of cuts: floor(500·700/900), floor(400·700/900).
    expect(left.parts).toEqual([cut('nw', 200, 388), cut('sw', 200, 311)]);
  });

  it('keeps a passage between opposite corners by lowering both heights', () => {
    const shape = shapeOf([cut('nw', 700, 500), cut('se', 700, 500)]);
    expect(shape.parts).toEqual([cut('nw', 700, 350), cut('se', 700, 350)]);
    const [nw, se] = shape.voids;
    expect(se!.minY - nw!.maxY).toBe(HALL_LIMITS.minWall);
    expectCleanOutline(shape.outline);
    // Only one sum too big: nothing changes.
    expect(shapeOf([cut('ne', 700, 300), cut('sw', 700, 300)]).parts).toEqual([
      cut('ne', 700, 300),
      cut('sw', 700, 300),
    ]);
  });

  it('caps cuts when the room shrinks below them, dropping the ones too small', () => {
    expect(shapeOf([cut('nw', 500, 500)], 300, 300).parts).toEqual([cut('nw', 200, 200)]);
    expect(shapeOf([cut('nw', 200, 200), cut('ne', 200, 200)], 300, 300).parts).toEqual([
      cut('nw', 100, 200),
      cut('ne', 100, 200),
    ]);
    // 260 cm of cuts on a 200 cm budget: nw becomes 46 cm and is dropped.
    const shrunk = shapeOf([cut('nw', 60, 60), cut('ne', 200, 60)], 300, 300);
    expect(shrunk.dropped).toEqual([0]);
    expect(shrunk.parts).toEqual([cut('ne', 153, 60)]);
    expectCleanOutline(shrunk.outline);
  });

  it('adds an annex on each side, the left and top ones making the box negative', () => {
    expect(shapeOf([annex('top', 200, 300, 150)]).outline).toEqual([
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: -150 },
      { x: 500, y: -150 },
      { x: 500, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 800 },
      { x: 0, y: 800 },
    ]);
    expect(shapeOf([annex('top', 200, 300, 150)]).box).toEqual(box(0, -150, W, H));
    expect(shapeOf([annex('left', 100, 200, 120)]).box).toEqual(box(-120, 0, W, H));
    expect(shapeOf([annex('right', 100, 200, 120)]).box).toEqual(box(0, 0, 1120, H));
    expect(shapeOf([annex('bottom', 100, 200, 120)]).box).toEqual(box(0, 0, W, 920));
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const shape = shapeOf([annex(side, 100, 200, 120)]);
      expect(signedArea(shape.outline)).toBe(W * H + 200 * 120);
      expect(shape.outside).toHaveLength(2);
      expectCleanOutline(shape.outline);
    }
  });

  it('trims annexes off cuts and drops overlapping or too short ones', () => {
    const trimmed = shapeOf([cut('nw', 300, 200), annex('top', 100, 400, 150)]);
    expect(trimmed.parts).toEqual([cut('nw', 300, 200), annex('top', 300, 200, 150)]);
    expectCleanOutline(trimmed.outline);

    const short = shapeOf([cut('nw', 300, 200), annex('top', 0, 350, 150)]);
    expect(short.dropped).toEqual([1]);

    const overlapping = shapeOf([annex('top', 200, 300, 100), annex('top', 400, 300, 100)]);
    expect(overlapping.dropped).toEqual([1]);
    expect(overlapping.parts).toEqual([annex('top', 200, 300, 100)]);

    // The same wall stretch on another wall is fine.
    expect(shapeOf([annex('top', 200, 300, 100), annex('bottom', 200, 300, 100)]).dropped).toEqual(
      [],
    );
  });

  it('leaves no spikes where annexes touch', () => {
    const steps = shapeOf([annex('top', 200, 200, 100), annex('top', 400, 200, 200)]);
    expect(steps.dropped).toEqual([]);
    expect(steps.outline).toEqual([
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: -100 },
      { x: 400, y: -100 },
      { x: 400, y: -200 },
      { x: 600, y: -200 },
      { x: 600, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 800 },
      { x: 0, y: 800 },
    ]);
    const flush = shapeOf([annex('top', 200, 200, 100), annex('top', 400, 200, 100)]);
    expect(flush.outline.slice(1, 5)).toEqual([
      { x: 200, y: 0 },
      { x: 200, y: -100 },
      { x: 600, y: -100 },
      { x: 600, y: 0 },
    ]);
    // Annexes meeting at a corner of the room, and one flush with a cut.
    const corner = shapeOf([
      annex('top', 800, 200, 100),
      annex('right', 0, 200, 100),
      cut('sw', 200, 200),
      annex('bottom', 200, 300, 100),
      annex('left', 0, 300, 100),
    ]);
    expect(corner.dropped).toEqual([]);
    [steps, flush, corner].forEach((shape) => expectCleanOutline(shape.outline));
  });

  it('keeps every outline clean over many combinations', () => {
    const corners = [
      cut('nw', 400, 300),
      cut('ne', 700, 650),
      cut('se', 50, 900),
      cut('sw', 900, 60),
    ];
    const annexes = [
      annex('top', 0, 1000, 100),
      annex('right', 300, 300, 400),
      annex('bottom', 450, 100, 50),
      annex('left', 0, 120, 10_000),
      annex('top', 500, 100, 300),
    ];
    for (let mask = 0; mask < 1 << (corners.length + annexes.length); mask += 1) {
      const parts = [...corners, ...annexes].filter((_, i) => mask & (1 << i));
      for (const [width, height] of [
        [1000, 800],
        [300, 300],
      ] as const) {
        const shape = shapeOf(parts, width, height);
        expectCleanOutline(shape.outline);
        expect(shape.parts.length + shape.dropped.length).toBe(parts.length);
      }
    }
  });

  it('pins how stored halls are drawn', () => {
    const shape = shapeOf(
      [
        cut('nw', 300, 200),
        cut('se', 250, 250),
        annex('top', 500, 400, 200),
        annex('left', 400, 300, 150),
        annex('right', 0, 200, 100),
        cut('nw', 100, 100),
      ],
      1200,
      900,
    );
    expect(shape.dropped).toEqual([5]);
    expect(shape.outline).toMatchInlineSnapshot(`
      [
        {
          "x": 300,
          "y": 0,
        },
        {
          "x": 500,
          "y": 0,
        },
        {
          "x": 500,
          "y": -200,
        },
        {
          "x": 900,
          "y": -200,
        },
        {
          "x": 900,
          "y": 0,
        },
        {
          "x": 1300,
          "y": 0,
        },
        {
          "x": 1300,
          "y": 200,
        },
        {
          "x": 1200,
          "y": 200,
        },
        {
          "x": 1200,
          "y": 650,
        },
        {
          "x": 950,
          "y": 650,
        },
        {
          "x": 950,
          "y": 900,
        },
        {
          "x": 0,
          "y": 900,
        },
        {
          "x": 0,
          "y": 700,
        },
        {
          "x": -150,
          "y": 700,
        },
        {
          "x": -150,
          "y": 400,
        },
        {
          "x": 0,
          "y": 400,
        },
        {
          "x": 0,
          "y": 200,
        },
        {
          "x": 300,
          "y": 200,
        },
      ]
    `);
    expect(shape.outside).toMatchInlineSnapshot(`
      [
        {
          "maxX": 500,
          "maxY": 0,
          "minX": -150,
          "minY": -200,
        },
        {
          "maxX": 1300,
          "maxY": 0,
          "minX": 900,
          "minY": -200,
        },
        {
          "maxX": 300,
          "maxY": 200,
          "minX": -150,
          "minY": 0,
        },
        {
          "maxX": 0,
          "maxY": 400,
          "minX": -150,
          "minY": 200,
        },
        {
          "maxX": 1300,
          "maxY": 400,
          "minX": 1200,
          "minY": 200,
        },
        {
          "maxX": 1300,
          "maxY": 650,
          "minX": 1200,
          "minY": 400,
        },
        {
          "maxX": 1300,
          "maxY": 700,
          "minX": 950,
          "minY": 650,
        },
        {
          "maxX": 0,
          "maxY": 900,
          "minX": -150,
          "minY": 700,
        },
        {
          "maxX": 1300,
          "maxY": 900,
          "minX": 950,
          "minY": 700,
        },
      ]
    `);
  });
});

describe('reading stored parts', () => {
  it('turns anything that is not a list into no parts', () => {
    for (const value of [null, undefined, 'x', 42, {}, { 0: cut('nw', 100, 100) }]) {
      expect(readHallParts(value)).toEqual([]);
    }
  });

  it('drops invalid items, second cuts per corner and surplus annexes', () => {
    const annexes = Array.from({ length: 10 }, (_, i) => annex('top', i * 100, 100, 100));
    const read = readHallParts([
      cut('nw', 10, 10),
      { kind: 'cut', corner: 'xx', w: 100, h: 100 },
      { ...cut('nw', 100, 100), extra: true },
      { kind: 'cut', corner: 'nw', w: 100.5, h: 100 },
      'cut',
      null,
      cut('nw', 120, 130),
      cut('nw', 200, 200),
      ...annexes,
      annex('top', -1, 100, 100),
    ]);
    expect(read).toEqual([cut('nw', 120, 130), ...annexes.slice(0, HALL_LIMITS.maxAnnexes)]);
    expect(hallPartsSchema.safeParse(read).success).toBe(true);
  });

  it('validates submitted parts without a default', () => {
    expect(hallPartsSchema.safeParse([cut('nw', 100, 100), cut('nw', 200, 200)]).success).toBe(
      false,
    );
    const nine = Array.from({ length: 9 }, (_, i) => annex('top', i * 100, 100, 100));
    expect(hallPartsSchema.safeParse(nine).success).toBe(false);
    expect(hallPartsSchema.safeParse(undefined).success).toBe(false);
    expect(patchPlanSchema.parse({ widthCm: 900 })).toEqual({ widthCm: 900 });
    expect(patchPlanSchema.parse({ parts: [] })).toEqual({ parts: [] });
    expect(patchPlanSchema.safeParse({ parts: [cut('ne', 40, 100)] }).success).toBe(false);
    expect(createHallSchema.parse({ name: 'Hall' }).parts).toEqual([]);
    expect(updateHallSchema.parse({ name: 'Hall' })).not.toHaveProperty('parts');
    expect(updateHallSchema.parse({ parts: [cut('se', 100, 100)] }).parts).toHaveLength(1);
  });
});

describe('inside the hall', () => {
  const notch = shapeOf([cut('nw', 300, 300)]);
  // Two prongs above the room with a gap between them.
  const u = shapeOf([annex('top', 0, 300, 400), annex('top', 700, 300, 400)]);

  it('counts walls as inside', () => {
    expect(pointInHall(notch, { x: 300, y: 100 })).toBe(true);
    expect(pointInHall(notch, { x: 100, y: 300 })).toBe(true);
    expect(pointInHall(notch, { x: 100, y: 100 })).toBe(false);
    expect(pointInHall(notch, { x: 500, y: 500 })).toBe(true);
    expect(pointInHall(notch, { x: 1001, y: 500 })).toBe(false);
    expect(pointInHall(u, { x: 500, y: -200 })).toBe(false);
    expect(pointInHall(u, { x: 150, y: -400 })).toBe(true);
  });

  it('tells boxes inside from boxes over a gap, even when every corner is inside', () => {
    expect(boxInHall(u, box(100, -300, 900, -100))).toBe(false);
    expect(boxInHall(u, box(0, -400, 300, 0))).toBe(true);
    expect(boxInHall(u, box(0, -400, 1000, 800))).toBe(false);
    expect(boxInHall(u, box(100, -300, 250, 500))).toBe(true);
    expect(boxInHall(notch, box(300, 0, 400, 300))).toBe(true);
    // Half a centimetre of tolerance, as for the plain room.
    expect(boxInHall(notch, box(299.5, 0, 400, 300))).toBe(true);
    expect(boxInHall(notch, box(299, 0, 400, 300))).toBe(false);
  });

  it('lists the walls with the way they face', () => {
    expect(wallsOf(shapeOf([])).map((w) => w.side)).toEqual(['top', 'right', 'bottom', 'left']);
    expect(wallsOf(notch).map((w) => w.side)).toEqual([
      'top',
      'right',
      'bottom',
      'left',
      'top',
      'left',
    ]);
  });
});

describe('elements and the hall shape', () => {
  const round = (x: number, y: number): PlacedElement => ({
    type: 'round',
    w: 180,
    h: 180,
    seatCount: 9,
    x,
    y,
    rotation: 0,
  });
  const parts = [cut('nw', 300, 300)];

  it('marks an element standing in a cut', () => {
    const hall = { widthCm: W, heightCm: H, parts };
    expect(outOfHall(round(500, 400), hall)).toEqual([]);
    expect(outOfHall(round(150, 150), hall).length).toBeGreaterThan(0);
    expect(outOfHall(round(330, 150), hall).length).toBeGreaterThan(0);
    expect(outOfHall(round(150, 450), hall)).toEqual([]);
    expect(outOfHall(round(40, 450), hall)).toEqual(['left']);
    expect(outOfHall(round(150, 150), { widthCm: W, heightCm: H, parts: [] })).toEqual([]);
  });

  it('lets an element stand in an annex', () => {
    const hall = { widthCm: W, heightCm: H, parts: [annex('top', 200, 500, 400)] };
    expect(outOfHall(round(450, -200), hall)).toEqual([]);
    expect(outOfHall(round(100, -200), hall).length).toBeGreaterThan(0);
    expect(outOfHall(round(450, -400), hall)).toContain('top');
  });

  it('snaps to the new walls and measures to them', () => {
    const hall = { widthCm: 2000, heightCm: 1000, parts: [cut('nw', 400, 300)] };
    const index = createSnapIndex([], hall);
    const snap = snapMove(index, box(405, 100, 505, 200), { grid: 20 });
    expect(snap.dx).toBe(-5);
    expect(snap.guides).toContainEqual({ axis: 'x', at: 400, from: 0, to: 300 });

    const beside = snapMove(index, box(550, 100, 650, 200), { grid: 0 });
    expect(beside.distances.filter((d) => d.axis === 'x').map((d) => [d.from, d.to])).toEqual([
      [400, 550],
      [650, 2000],
    ]);
    expect(beside.distances.find((d) => d.axis === 'y')).toMatchObject({ from: 0, to: 100 });
    const below = snapMove(index, box(150, 450, 250, 550), { grid: 0 });
    expect(below.distances.find((d) => d.axis === 'y')).toMatchObject({ from: 300, to: 450 });
  });

  it('adds no snap lines for a rectangle', () => {
    const plain = createSnapIndex([], { widthCm: 2000, heightCm: 1000 });
    const empty = createSnapIndex([], { widthCm: 2000, heightCm: 1000, parts: [] });
    expect(empty.lines).toEqual(plain.lines);
    expect(plain.lines.x.map((a) => a.value)).toEqual([0, 1000, 2000]);
  });
});

describe('the printed plan and the hall shape', () => {
  it('frames annexes', () => {
    const elements: PlacedElement[] = [];
    expect(planBox({ widthCm: W, heightCm: H, elements })).toEqual({
      x: -4,
      y: -4,
      width: 1008,
      height: 808,
    });
    expect(
      planBox({ widthCm: W, heightCm: H, parts: [annex('top', 0, 200, 150)], elements }),
    ).toEqual({ x: -4, y: -154, width: 1008, height: 958 });
  });

  it('keeps names out of a cut corner', () => {
    // One chair on top of the table; its name runs upwards towards the cut.
    const table = {
      id: 't1',
      type: 'round' as const,
      w: 120,
      h: 120,
      seatCount: 1,
      x: 150,
      y: 420,
      rotation: 0,
    };
    const seats = new Map([['t1', new Map([[0, { firstName: 'Ann', lastName: 'Lee' }]])]]);
    const sizes = planLabelSizes(50);
    const plain = placePlanLabels([table], seats, { hall: { widthCm: W, heightCm: H }, ...sizes });
    expect(plain.mode).toBe('names');
    const cutHall = { widthCm: W, heightCm: H, parts: [cut('nw', 300, 300)] };
    expect(placePlanLabels([table], seats, { hall: cutHall, ...sizes }).mode).toBe('numbers');
  });
});

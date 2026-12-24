import { describe, expect, it } from 'vitest';
import {
  createElementSchema,
  elementShapeSchema,
  patchElementSchema,
  saveVersionSchema,
} from '../src/contracts/floor.js';
import {
  alignElements,
  boundsOf,
  CHAIR_SIZE_CM,
  collisionBetween,
  createSnapIndex,
  createSpatialGrid,
  DEFAULT_PARAMS,
  DEFAULT_SIZE,
  defaultSeats,
  describeElement,
  distributeElements,
  ELEMENT_TYPES,
  elementSvg,
  findCollisions,
  fitName,
  hitTest,
  invertElementChange,
  layoutSeatLabels,
  localSeats,
  maxSeats,
  minSize,
  outlinePath,
  outOfHall,
  partsOf,
  remapSeats,
  resizedSeatCount,
  seatsOf,
  snapMove,
  TABLE_TYPES,
  toPlan,
  type PlacedElement,
  type Seat,
  type SeatLabel,
  type ShapeParams,
  type TableType,
} from '../src/floor/index.js';
import { polygonsOverlap, rotatePoint, type Point } from '../src/floor/math.js';

const table = (
  type: TableType,
  w: number,
  h: number,
  seatCount: number,
  shapeParams: ShapeParams = {},
  place: Partial<PlacedElement> = {},
): PlacedElement => ({
  type,
  w,
  h,
  seatCount,
  shapeParams,
  x: 1000,
  y: 800,
  rotation: 0,
  ...place,
});

const SHAPES: [string, Omit<PlacedElement, 'seatCount'>][] = [
  ['round', table('round', 180, 180, 0)],
  ['small round', table('round', 80, 80, 0)],
  ['rect', table('rect', 200, 100, 0)],
  ['rect with ends', table('rect', 240, 100, 0, { ends: true })],
  ['banquet', table('banquet', 600, 100, 0, { modules: 3 })],
  ['banquet with ends', table('banquet', 500, 100, 0, { modules: 2, ends: true })],
  ['t', table('t', 500, 360, 0, { depth: 100 })],
  ['t with ends', table('t', 500, 360, 0, { depth: 100, ends: true })],
  ['narrow t', table('t', 220, 160, 0, { depth: 100, ends: true })],
  ['u', table('u', 600, 400, 0, { depth: 100 })],
  ['u inside and ends', table('u', 600, 400, 0, { depth: 100, ends: true, inner: true })],
  ['narrow u', table('u', 300, 160, 0, { depth: 100, inner: true })],
];

const counts = (shape: Omit<PlacedElement, 'seatCount'>) =>
  Array.from({ length: Math.min(40, maxSeats(shape)) }, (_, i) => i + 1);

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Distance from a point to the table top. */
function clearance(element: PlacedElement, seat: Seat): number {
  if (element.type === 'round') return Math.hypot(seat.x, seat.y) - element.w / 2;
  return Math.min(
    ...partsOf(element).map((p) =>
      Math.hypot(
        Math.max(p.x - seat.x, 0, seat.x - p.x - p.w),
        Math.max(p.y - seat.y, 0, seat.y - p.y - p.h),
      ),
    ),
  );
}

describe('shape contract', () => {
  it('accepts every type at its default size and seat count', () => {
    for (const type of ELEMENT_TYPES) {
      const shape = { type, ...DEFAULT_SIZE[type], shapeParams: DEFAULT_PARAMS[type] };
      const result = elementShapeSchema.safeParse({ ...shape, seatCount: defaultSeats(shape) });
      expect(result.success, type).toBe(true);
    }
  });

  it('gives about 60 cm per person', () => {
    expect(defaultSeats({ type: 'round', w: 180, h: 180 })).toBe(9);
    expect(defaultSeats({ type: 'round', w: 150, h: 150 })).toBe(8);
    expect(defaultSeats({ type: 'rect', w: 200, h: 100 })).toBe(6);
    expect(defaultSeats({ type: 'rect', w: 200, h: 100, shapeParams: { ends: true } })).toBe(8);
    expect(defaultSeats({ type: 'banquet', w: 500, h: 100 })).toBe(16);
    expect(maxSeats({ type: 'round', w: 180, h: 180 })).toBe(12);
    expect(maxSeats({ type: 'stage', w: 500, h: 200 })).toBe(0);
  });

  it.each([
    [{ type: 'round', w: 70, h: 70, seatCount: 1 }, 'w'],
    [{ type: 'round', w: 180, h: 160, seatCount: 1 }, 'h'],
    [{ type: 'round', w: 180, h: 180, seatCount: 13 }, 'seatCount'],
    [{ type: 'rect', w: 200, h: 100, seatCount: 1, shapeParams: { modules: 2 } }, 'shapeParams'],
    [{ type: 'banquet', w: 300, h: 100, seatCount: 1, shapeParams: { modules: 4 } }, 'w'],
    [{ type: 'u', w: 250, h: 300, seatCount: 1 }, 'w'],
    [{ type: 't', w: 400, h: 140, seatCount: 1 }, 'h'],
    [{ type: 'bar', w: 300, h: 80, seatCount: 1 }, 'seatCount'],
  ])('rejects %j', (shape, field) => {
    const result = elementShapeSchema.safeParse(shape);
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]!.path).toEqual([field]);
  });

  it('keeps every minimum size valid with at least one seat on tables', () => {
    for (const type of TABLE_TYPES) {
      const size = minSize(type, DEFAULT_PARAMS[type]);
      expect(maxSeats({ type, ...size })).toBeGreaterThan(0);
    }
  });
});

describe('free text', () => {
  it('refuses characters the database cannot store', () => {
    const element = { type: 'stage', x: 0, y: 0 };
    for (const bad of ['a\u0000', '\ud800']) {
      expect(createElementSchema.safeParse({ ...element, text: bad }).success).toBe(false);
      expect(createElementSchema.safeParse({ ...element, tableLabel: bad }).success).toBe(false);
      expect(patchElementSchema.safeParse({ text: bad }).success).toBe(false);
      expect(saveVersionSchema.safeParse({ name: bad }).success).toBe(false);
    }
  });
});

describe('seat layout', () => {
  it.each(SHAPES)('places 1..40 chairs around a %s without overlaps', (_, shape) => {
    for (const seatCount of counts(shape)) {
      const element = { ...shape, seatCount };
      const seats = localSeats(element);
      expect(seats.map((s) => s.index)).toEqual([...Array(seatCount).keys()]);
      seats.forEach((seat, i) => {
        expect(clearance(element, seat)).toBeGreaterThan(27.9);
        for (const other of seats.slice(i + 1)) {
          expect(distance(seat, other), `${seatCount}: ${i}/${other.index}`).toBeGreaterThan(
            CHAIR_SIZE_CM - 0.1,
          );
        }
      });
    }
  });

  it.each(SHAPES)('changes only the tail when a %s shrinks or grows', (_, shape) => {
    const all = localSeats({ ...shape, seatCount: maxSeats(shape) });
    for (const seatCount of counts(shape)) {
      const seats = localSeats({ ...shape, seatCount });
      if (shape.type === 'round') {
        // Positions spread out, but the order around the table stays.
        seats.forEach((s) => {
          expect(s.angle).toBeCloseTo((270 + (s.index * 360) / seatCount) % 360, 1);
        });
        continue;
      }
      // Every index stays on its side of the table.
      expect(seats.map((s) => s.angle)).toEqual(all.slice(0, seatCount).map((s) => s.angle));
      for (const angle of new Set(seats.map((s) => s.angle))) {
        const side = seats.filter((s) => s.angle === angle);
        const along = angle === 90 || angle === 270 ? 'x' : 'y';
        const sorted = [...side].sort((a, b) => a.x - b.x || a.y - b.y);
        // Sides made of one run keep index order along the run.
        if (shape.type === 'rect' || shape.type === 'banquet') {
          expect(sorted.map((s) => s[along])).toEqual(side.map((s) => s[along]));
        }
      }
    }
  });

  it('puts seat pairs face to face on long tables, whatever the size', () => {
    for (const [w, modules] of [
      [400, 1],
      [500, 2],
      [900, 4],
    ] as const) {
      const seats = localSeats(table('banquet', w, 100, 12, { modules }));
      for (let i = 0; i < seats.length; i += 2) {
        expect([seats[i]!.angle, seats[i + 1]!.angle]).toEqual([270, 90]);
        expect(seats[i]!.x).toBeCloseTo(seats[i + 1]!.x);
      }
    }
  });

  it('only adds or removes the tail when end seats are toggled', () => {
    const plain = table('rect', 240, 100, 8);
    const ends = table('rect', 240, 100, 10, { ends: true });
    expect(localSeats(ends).slice(0, 8)).toEqual(localSeats(plain));
    expect(
      localSeats(ends)
        .slice(8)
        .map((s) => [s.x, s.y]),
    ).toEqual([
      [-148, 0],
      [148, 0],
    ]);
  });

  it.each([
    ['is widened', table('rect', 320, 100, 10, { ends: true })],
    ['gets deeper ends', table('rect', 240, 140, 10, { ends: true })],
    ['is narrowed', table('rect', 180, 100, 10, { ends: true })],
  ])('keeps seated guests on their side when a table with ends %s', (_, shape) => {
    const before = table('rect', 240, 100, 10, { ends: true });
    const after = { ...shape, seatCount: resizedSeatCount(before, shape) };
    const moves = remapSeats(before, after, [...Array(10).keys()]);
    expect(new Set(moves.values()).size).toBe(10);
    const to = localSeats(after);
    expect([...Array(10).keys()].map((i) => to[moves.get(i)!]!.angle)).toEqual(
      localSeats(before).map((s) => s.angle),
    );
  });

  it('adds and removes exactly the end chairs when ends are toggled without a count', () => {
    const plain = table('rect', 240, 100, 8);
    const ends = table('rect', 240, 100, 10, { ends: true });
    expect(resizedSeatCount(plain, ends)).toBe(10);
    expect(resizedSeatCount({ ...plain, seatCount: 3 }, ends)).toBe(10);
    expect(resizedSeatCount(ends, plain)).toBe(8);
    expect(resizedSeatCount({ ...ends, seatCount: 6 }, plain)).toBe(6);
  });

  it('keeps indices when nothing but the seat count changes', () => {
    const before = table('banquet', 500, 100, 18, { modules: 2, ends: true });
    const moves = remapSeats(before, { ...before, seatCount: 6 }, [0, 5, 7, 17]);
    expect([...moves]).toEqual([
      [0, 0],
      [5, 5],
    ]);
  });

  it('never seats anybody across a joint of a banquet table', () => {
    const element = table('banquet', 500, 100, 0, { modules: 2 });
    for (const seatCount of counts(element)) {
      for (const seat of localSeats({ ...element, seatCount })) {
        expect(Math.abs(seat.x)).toBeGreaterThanOrEqual(22);
      }
    }
  });

  it('rotates with the element', () => {
    const element = table('rect', 200, 100, 4, {}, { rotation: 90, x: 500, y: 500 });
    const local = localSeats(element);
    seatsOf(element).forEach((seat, i) => {
      const turned = rotatePoint(local[i]!, 90);
      expect(seat.x).toBeCloseTo(500 + turned.x, 1);
      expect(seat.y).toBeCloseTo(500 + turned.y, 1);
      expect(seat.angle).toBeCloseTo((local[i]!.angle + 90) % 360);
    });
  });
});

describe('bounds, hits and collisions', () => {
  it('includes chairs and follows rotation', () => {
    const element = table('rect', 200, 100, 6, {}, { x: 500, y: 500 });
    expect(boundsOf(element, { seats: false })).toEqual({
      minX: 400,
      minY: 450,
      maxX: 600,
      maxY: 550,
    });
    expect(boundsOf(element)).toEqual({ minX: 400, minY: 402, maxX: 600, maxY: 598 });
    expect(boundsOf({ ...element, rotation: 90 }, { seats: false })).toEqual({
      minX: 450,
      minY: 400,
      maxX: 550,
      maxY: 600,
    });
  });

  it('finds the chair or table under a point', () => {
    const element = table('rect', 200, 100, 6, {}, { x: 500, y: 500, rotation: 180 });
    const [first] = seatsOf(element);
    expect(hitTest(element, first!)).toEqual({ kind: 'seat', index: 0 });
    expect(hitTest(element, { x: 500, y: 500 })).toEqual({ kind: 'body' });
    expect(hitTest(element, { x: 750, y: 500 })).toBeNull();
    expect(hitTest(element, { x: 610, y: 500 }, 15)).toEqual({ kind: 'body' });
  });

  it('tells overlapping tables from tables that are only tight', () => {
    const a = table('round', 180, 180, 9, {}, { x: 500, y: 500 });
    expect(collisionBetween(a, { ...a, x: 650 })).toBe('overlap');
    expect(collisionBetween(a, { ...a, x: 720 })).toBe('tight');
    expect(collisionBetween(a, { ...a, x: 900 })).toBeNull();
    const rect = table('rect', 200, 100, 6, {}, { x: 500, y: 500 });
    expect(collisionBetween(a, { ...rect, x: 660, rotation: 45 })).toBe('overlap');
    expect(collisionBetween(rect, { ...rect, y: 610 })).toBe('tight');
    // The hollow of a U table is free.
    const u = table('u', 700, 500, 0, { depth: 100 }, { x: 500, y: 500 });
    const small = table('round', 80, 80, 0, {}, { x: 500, y: 600 });
    expect(collisionBetween(u, small)).toBeNull();
    expect(
      findCollisions([
        { ...a, id: 'a' },
        { ...a, id: 'b', x: 650 },
        { ...a, id: 'c', x: 1500 },
      ]),
    ).toEqual([{ a: 'a', b: 'b', kind: 'overlap' }]);
  });

  it('queries only neighbours in the spatial grid', () => {
    const grid = createSpatialGrid([
      { id: 'a', box: { minX: 0, minY: 0, maxX: 100, maxY: 100 } },
      { id: 'b', box: { minX: 2000, minY: 0, maxX: 2100, maxY: 100 } },
    ]);
    expect(grid.query({ minX: 50, minY: 50, maxX: 60, maxY: 60 })).toEqual(['a']);
    grid.set('b', { minX: 40, minY: 40, maxX: 80, maxY: 80 });
    expect(grid.query({ minX: 50, minY: 50, maxX: 60, maxY: 60 })).toEqual(['a', 'b']);
    grid.remove('a');
    expect(grid.query({ minX: 0, minY: 0, maxX: 3000, maxY: 3000 })).toEqual(['b']);
  });

  it('reports the walls an element crosses, chairs included', () => {
    const hall = { widthCm: 1000, heightCm: 800 };
    const element = table('round', 180, 180, 9, {}, { x: 500, y: 400 });
    expect(outOfHall(element, hall)).toEqual([]);
    expect(outOfHall({ ...element, x: 120 }, hall)).toEqual(['left']);
    expect(outOfHall({ ...element, x: 990, y: 790 }, hall)).toEqual(['right', 'bottom']);
  });
});

describe('alignment and snapping', () => {
  const at = (id: string, x: number, y: number, w = 100) => ({
    id,
    ...table('rect', w, 100, 0, {}, { x, y }),
  });

  it('aligns and distributes', () => {
    const items = [at('a', 100, 100), at('b', 300, 130, 200), at('c', 800, 170)];
    expect(alignElements(items, 'top')).toEqual([
      { id: 'b', x: 300, y: 100 },
      { id: 'c', x: 800, y: 100 },
    ]);
    expect(alignElements(items, 'left')).toEqual([
      { id: 'b', x: 150, y: 130 },
      { id: 'c', x: 100, y: 170 },
    ]);
    // Gaps of 175 cm on both sides of the wider middle table.
    expect(distributeElements(items, 'horizontal')).toEqual([{ id: 'b', x: 450, y: 130 }]);
  });

  const hall = { widthCm: 2000, heightCm: 1000 };
  const box = (x: number, y: number, w = 100, h = 100) => ({
    minX: x - w / 2,
    minY: y - h / 2,
    maxX: x + w / 2,
    maxY: y + h / 2,
  });

  it('snaps to centres and edges of neighbours and shows guides', () => {
    const index = createSnapIndex([{ id: 'a', box: box(300, 300) }], hall);
    const snap = snapMove(index, box(606, 295), { grid: 20 });
    expect(snap.dy).toBe(5);
    expect(snap.guides).toContainEqual({ axis: 'y', at: 300, from: 250, to: 650 });
  });

  it('falls back to the grid away from everything', () => {
    const index = createSnapIndex([], hall);
    const snap = snapMove(index, box(533, 747), { grid: 20, threshold: 8 });
    expect([snap.dx, snap.dy, snap.guides]).toEqual([7, -7, []]);
  });

  it('repeats a gap and centres between two neighbours', () => {
    const row = createSnapIndex(
      [
        { id: 'a', box: box(200, 500) },
        { id: 'b', box: box(367, 500) },
      ],
      hall,
    );
    // The third table continues the 67 cm rhythm.
    const next = snapMove(row, box(530, 500), { grid: 0 });
    expect(next.dx).toBe(4);
    expect(next.distances.filter((d) => d.axis === 'x' && d.equal)[0]).toMatchObject({
      from: 417,
      to: 484,
    });
    const between = createSnapIndex(
      [
        { id: 'a', box: box(200, 500) },
        { id: 'b', box: box(613, 500) },
      ],
      hall,
    );
    expect(snapMove(between, box(400, 500), { grid: 0 }).dx).toBe(6.5);
  });
});

const measure = (text: string, size: number) => [...text].length * size * 0.55;

function corners(label: SeatLabel, fontSize: number): Point[] {
  const half = (fontSize * 1.15) / 2;
  const from = { start: 0, center: -label.width / 2, end: -label.width }[label.align];
  return [
    { x: from, y: -half },
    { x: from + label.width, y: -half },
    { x: from + label.width, y: half },
    { x: from, y: half },
  ].map((c) => {
    const p = rotatePoint(c, label.rotation);
    return { x: label.x + p.x, y: label.y + p.y };
  });
}

const namesFor = (n: number) =>
  new Map(
    Array.from({ length: n }, (_, i) => [
      i,
      { firstName: i % 3 === 0 ? 'Олександра' : 'Ія', lastName: 'Коваленко' },
    ]),
  );

describe('name labels', () => {
  it('shortens to "Ім’я П." and further only when needed', () => {
    const name = { firstName: 'Олександра', lastName: 'Коваленко' };
    expect(fitName(name, 200, 12, measure)).toBe('Олександра Коваленко');
    expect(fitName(name, 90, 12, measure)).toBe('Олександра К.');
    expect(fitName(name, 60, 12, measure)).toBe('Олекс… К.');
    expect(fitName(name, 33, 12, measure)).toBe('О. К.');
    expect(fitName(name, 5, 12, measure)).toBeNull();
    expect(fitName({ firstName: 'Ян' }, 40, 12, measure)).toBe('Ян');
  });

  it.each(SHAPES)('never overlaps names or the table number on a %s', (_, shape) => {
    for (const seatCount of counts(shape)) {
      for (const rotation of [0, 37]) {
        const element = { ...shape, seatCount, rotation };
        const labels = layoutSeatLabels(element, namesFor(seatCount), { fontSize: 12, measure });
        expect(labels).toHaveLength(seatCount);
        const shown = labels.filter((l) => !l.hidden);
        const boxes = shown.map((l) => corners(l, 12));
        boxes.forEach((box, i) => {
          expect(shown[i]!.rotation).toBeGreaterThanOrEqual(-90);
          expect(shown[i]!.rotation).toBeLessThanOrEqual(90);
          for (const other of boxes.slice(i + 1)) {
            expect(polygonsOverlap(box, other)).toBe(false);
          }
          const number = toPlan(element, { x: 0, y: 0 });
          if (element.type === 'round') {
            for (const c of box) expect(distance(c, number)).toBeGreaterThan(30);
          }
        });
      }
    }
  });

  it('writes the long sides of a head table inside it, each name in its own place', () => {
    const head = { ...table('rect', 360, 100, 6), x: 500, y: 300 };
    const labels = layoutSeatLabels(head, namesFor(6), { fontSize: 14, measure });
    expect(labels.every((l) => l.align === 'center' && !l.hidden && l.rotation === 0)).toBe(true);
    expect(labels.every((l) => Math.abs(l.y - head.y) > 18)).toBe(true);
    const turned = layoutSeatLabels({ ...head, rotation: 90 }, namesFor(6), {
      fontSize: 14,
      measure,
    });
    expect(turned.every((l) => l.rotation === 90 && Math.abs(l.x - head.x) > 18)).toBe(true);
    const shallow = layoutSeatLabels({ ...head, h: 60 }, namesFor(6), { fontSize: 14, measure });
    expect(shallow.every((l) => l.placement === 'outside')).toBe(true);
  });

  it('writes inside a roomy round table and outside a dense one', () => {
    const big = table('round', 300, 300, 8);
    const inside = layoutSeatLabels(big, namesFor(8), { fontSize: 10, measure });
    expect(inside.every((l) => l.placement === 'inside' && !l.hidden)).toBe(true);
    const dense = layoutSeatLabels(table('round', 180, 180, 12), namesFor(12), {
      fontSize: 12,
      measure,
    });
    expect(dense.every((l) => l.placement === 'outside' && !l.hidden)).toBe(true);
  });
});

describe('drawing', () => {
  it('describes the body, chairs and upright text of every type', () => {
    for (const type of ELEMENT_TYPES) {
      const shape = { type, ...DEFAULT_SIZE[type], shapeParams: DEFAULT_PARAMS[type] };
      const element = {
        ...shape,
        seatCount: defaultSeats(shape),
        x: 10,
        y: 20,
        rotation: 30,
        tableLabel: '7',
        text: 'Бар <1>',
      };
      const drawing = describeElement(element);
      expect(drawing.shapes.filter((s) => s.kind === 'chair')).toHaveLength(element.seatCount);
      expect(drawing.shapes.length).toBeGreaterThan(0);
      const svg = elementSvg(element);
      expect(svg).toContain('translate(10 20) rotate(30)');
      expect(svg).not.toContain('<1>');
    }
  });

  it('draws and hits an unequal column as an ellipse', () => {
    const element: PlacedElement = {
      type: 'column',
      w: 120,
      h: 40,
      seatCount: 0,
      x: 0,
      y: 0,
      rotation: 0,
    };
    expect(describeElement(element).shapes).toEqual([
      { kind: 'path', role: 'column', d: 'M-60 0 A60 20 0 1 0 60 0 A60 20 0 1 0 -60 0 Z' },
    ]);
    expect(hitTest(element, { x: 55, y: 0 })).toEqual({ kind: 'body' });
    expect(hitTest(element, { x: 55, y: 18 })).toBeNull();
    expect(describeElement({ ...element, w: 40 }).shapes[0]).toMatchObject({ kind: 'circle' });
  });

  it.each([1, 2, 3, 4, 6])('keeps the number of a %i module banquet off the joints', (modules) => {
    const element = table('banquet', 600, 100, 0, { modules });
    const number = describeElement({ ...element, tableLabel: '7' }).shapes.find(
      (s) => s.kind === 'text',
    ) as { x: number };
    for (const part of partsOf(element).slice(1)) {
      expect(Math.abs(number.x - part.x)).toBeGreaterThanOrEqual(part.w / 2 - 0.01);
    }
  });

  it('outlines a T table as one piece', () => {
    expect(outlinePath(table('t', 400, 300, 0, { depth: 100 }))).toBe(
      'M-200 -150 L200 -150 L200 -50 L50 -50 L50 150 L-50 150 L-50 -50 L-200 -50 Z',
    );
  });
});

describe('history', () => {
  const element = (revision: number, x: number) => ({ id: 'e', revision, x });

  it('inverts element changes', () => {
    expect(
      invertElementChange({
        kind: 'update',
        before: element(1, 10),
        after: element(2, 50),
        keys: ['x'],
      }),
    ).toEqual({ kind: 'update', elementId: 'e', revision: 2, changes: { x: 10 } });
    expect(invertElementChange({ kind: 'delete', element: element(3, 0) }).kind).toBe('restore');
    expect(invertElementChange({ kind: 'create', element: element(3, 0) }).kind).toBe('delete');
    expect(invertElementChange({ kind: 'restore', element: element(3, 0) }).kind).toBe('delete');
  });
});

describe('speed for a 40-table hall', () => {
  const tables = Array.from({ length: 40 }, (_, i) => ({
    id: `t${i}`,
    ...table(
      'round',
      180,
      180,
      10,
      {},
      { x: 200 + (i % 8) * 340, y: 200 + Math.floor(i / 8) * 340 },
    ),
  }));

  it('snaps and tests collisions well within a frame', () => {
    const index = createSnapIndex(
      tables.slice(1).map((t) => ({ id: t.id, box: boundsOf(t, { seats: false }) })),
      { widthCm: 3000, heightCm: 2000 },
    );
    const grid = createSpatialGrid(tables.map((t) => ({ id: t.id, box: boundsOf(t) })));
    const started = performance.now();
    for (let frame = 0; frame < 100; frame += 1) {
      const moving = { ...tables[0]!, x: 200 + frame * 7 };
      snapMove(index, boundsOf(moving, { seats: false }), { grid: 20 });
      for (const id of grid.query(boundsOf(moving))) {
        if (id !== moving.id) collisionBetween(moving, tables[Number(id.slice(1))]!);
      }
    }
    expect((performance.now() - started) / 100).toBeLessThan(8);
  });
});

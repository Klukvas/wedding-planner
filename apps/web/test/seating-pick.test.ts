/** A selected table keeps its chairs usable, with a mouse and with a finger. */
import type { ElementDto } from '@wp/core/contracts/floor';
import { seatsOf } from '@wp/core/floor';
import { describe, expect, it } from 'vitest';
import { handleLayout, handlePoints, resizedFrom } from '../src/lib/floor/handles.js';
import { chairReach, pressTarget } from '../src/lib/floor/pick.js';

const table: ElementDto = {
  id: 't7',
  type: 'round',
  x: 1000,
  y: 700,
  rotation: 0,
  w: 180,
  h: 180,
  shapeParams: {},
  seatCount: 10,
  tableLabel: '7',
  text: null,
  locked: false,
  zIndex: 0,
  revision: 1,
  deleted: false,
};

// The fit of a tablet, 53 %, what a finger tap zooms to, and close up.
const SCALES = [0.2, 0.318, 0.66, 1.2, 2.4];

describe.each([false, true])('a selected table, finger: %s', (coarse) => {
  const press = (scale: number, point: { x: number; y: number }) =>
    pressTarget(
      [table],
      { scale, x: 0, y: 0 },
      { x: point.x * scale, y: point.y * scale },
      coarse,
      table,
    );

  it.each(SCALES)('keeps every chair its own at scale %s', (scale) => {
    for (const seat of seatsOf(table)) {
      const found = press(scale, seat);
      expect(found.handle, `seat ${seat.index}`).toBeNull();
      expect(found.seat?.seatIndex, `seat ${seat.index}`).toBe(seat.index);
    }
  });

  it.each(SCALES)('has every handle a full target away from the chairs at scale %s', (scale) => {
    const { pad, radius, stem } = handleLayout(coarse);
    const points = handlePoints(table, stem / scale, pad / scale);
    for (const [kind, point] of Object.entries(points)) {
      expect(press(scale, point).handle, kind).toBe(kind);
      const gap = Math.min(...seatsOf(table).map((c) => Math.hypot(c.x - point.x, c.y - point.y)));
      // The two targets do not overlap.
      expect(gap * scale, kind).toBeGreaterThanOrEqual(
        radius + chairReach(scale, coarse) * scale - 1,
      );
    }
    // The turning handle and the one below it are two targets, not one.
    expect((points.n.y - points.rotate.y) * scale).toBeGreaterThanOrEqual(radius * 2 - 0.01);
  });
});

it('resizes from wherever the handle was taken, without a jump', () => {
  const press = { x: 1000 + 200, y: 710 };
  expect(resizedFrom(table, 'e', press, press, 20)).toMatchObject({ w: 180, h: 180 });
  const moved = { x: press.x + 50, y: press.y };
  expect(resizedFrom(table, 'e', press, moved, 20)).toMatchObject({ w: 280, h: 280 });
});

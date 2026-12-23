/** Where a cropped photograph lies, for any photograph and any frame. */
import { describe, expect, it } from 'vitest';
import { coverCrop, seamClear, tooSmall } from '../src/components/site/crop';

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return { between: (from: number, to: number) => from + next() * (to - from), next };
}

/** A side from a thumbnail to a wide screen, ratios from panorama to tall strip. */
function sample(seed: number) {
  const r = random(seed);
  const frame = { width: r.between(40, 2000), height: r.between(40, 2000) };
  const image = { width: r.between(60, 6000), height: r.between(60, 6000) };
  // Half of the points sit near an edge, where the clamping happens.
  const share = () => (r.next() < 0.5 ? (r.next() < 0.5 ? 0 : 1) * 0.9 + r.next() * 0.1 : r.next());
  const focus = { x: share(), y: share() };
  const hidden = r.next() < 0.5 ? 0 : r.between(0, frame.height * 0.6);
  return { frame, image, focus, hidden };
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

describe('a crop that keeps the chosen point', () => {
  const cases = Array.from({ length: 20_000 }, (_, i) => ({ seed: i + 1, ...sample(i + 1) }));

  it('fills the frame and never stretches or enlarges beyond filling it', () => {
    for (const { seed, frame, image, focus, hidden } of cases) {
      const box = coverCrop(frame, image, focus, hidden);
      expect(box.x, `seed ${seed}`).toBeLessThanOrEqual(0);
      expect(box.y, `seed ${seed}`).toBeLessThanOrEqual(0);
      expect(box.x + box.width, `seed ${seed}`).toBeGreaterThanOrEqual(frame.width - 1e-6);
      expect(box.y + box.height, `seed ${seed}`).toBeGreaterThanOrEqual(frame.height - 1e-6);
      expect(box.width / box.height, `seed ${seed}`).toBeCloseTo(image.width / image.height, 6);
      expect(near(box.width, frame.width) || near(box.height, frame.height), `seed ${seed}`).toBe(
        true,
      );
    }
  });

  it('puts the point in the middle of what can be seen, or as near as the edges allow', () => {
    for (const { seed, frame, image, focus, hidden } of cases) {
      const box = coverCrop(frame, image, focus, hidden);
      const axis = (start: number, size: number, share: number, room: number, seen: number) => {
        const at = start + share * size;
        if (near(at, seen / 2)) return;
        // Short of the middle: the picture's edge is already at the frame's.
        if (at < seen / 2) expect(near(start, 0), `seed ${seed}`).toBe(true);
        else expect(near(start + size, room), `seed ${seed}`).toBe(true);
      };
      axis(box.x, box.width, focus.x, frame.width, frame.width);
      axis(box.y, box.height, focus.y, frame.height, frame.height - hidden);
    }
  });

  it('keeps the point inside the frame', () => {
    for (const { seed, frame, image, focus, hidden } of cases) {
      const box = coverCrop(frame, image, focus, hidden);
      const x = box.x + focus.x * box.width;
      const y = box.y + focus.y * box.height;
      expect(x >= -1e-6 && x <= frame.width + 1e-6, `seed ${seed}`).toBe(true);
      expect(y >= -1e-6 && y <= frame.height + 1e-6, `seed ${seed}`).toBe(true);
    }
  });

  it('centres a face that an edge would have cut in half', () => {
    // A wide picture in an upright frame, the couple right of the middle.
    const box = coverCrop(
      { width: 300, height: 500 },
      { width: 1600, height: 1000 },
      {
        x: 0.75,
        y: 0.5,
      },
    );
    expect(box.x + 0.75 * box.width).toBeCloseTo(150, 6);
  });
});

describe('a plate across the foot of a photograph', () => {
  it('overlaps the picture only where no chosen face can be under it', () => {
    expect(seamClear({ x: 0.5, y: 1 / 3 })).toBe(true);
    expect(seamClear({ x: 0.5, y: 0.5 })).toBe(true);
    expect(seamClear({ x: 0.5, y: 0.8 })).toBe(false);
    expect(seamClear(undefined)).toBe(true);
  });
});

describe('a photograph too small to be shown large', () => {
  it('is told from one that is large enough', () => {
    expect(tooSmall({ width: 90, height: 120 })).toBe(true);
    expect(tooSmall({ width: 4000, height: 300 })).toBe(true);
    expect(tooSmall({ width: 800, height: 1200 })).toBe(false);
    expect(tooSmall({ width: 1600, height: 900 })).toBe(false);
  });
});

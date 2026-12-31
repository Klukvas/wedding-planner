import { describe, expect, it } from 'vitest';
import {
  cardAt,
  copiesNeeded,
  leftOf,
  nearestIndex,
  recentre,
  recentreGlide,
  stepTarget,
  wrap,
} from '../src/components/landing/slider-state.js';

/** A row of `sets` copies, the real cards and `sets` copies again, `pitch` px apart. */
const row = (count: number, sets: number, pitch: number) =>
  Array.from({ length: (2 * sets + 1) * count }, (_, i) => i * pitch);

describe('endless slider arithmetic', () => {
  it('wraps indices from below zero and past the end', () => {
    expect(wrap(-1, 8)).toBe(7);
    expect(wrap(-9, 8)).toBe(7);
    expect(wrap(8, 8)).toBe(0);
    expect(wrap(13, 4)).toBe(1);
  });

  it('brings any card into the real set by whole sets and leaves real cards alone', () => {
    // Eight cards, two sets each side: the real ones are 16..23.
    expect(recentre(16, 8, 2)).toBe(0);
    expect(recentre(23, 8, 2)).toBe(0);
    expect(recentre(24, 8, 2)).toBe(-8);
    expect(recentre(15, 8, 2)).toBe(8);
    expect(recentre(0, 8, 2)).toBe(16);
    expect(recentre(39, 8, 2)).toBe(-16);
    expect(recentre(5, 4, 1)).toBe(0);
  });

  it('keeps the part of a card when the jump is made from between two cards', () => {
    // Fractional pitch, as above 900 px: 336.43 px card plus 24 px gap.
    const lefts = row(8, 2, 360.4705);
    const left = lefts[25]! + 100;
    const at = nearestIndex(lefts, left);
    expect(at).toBe(25);
    const jumped = left + lefts[at + recentre(at, 8, 2)]! - lefts[at]!;
    expect(jumped - lefts[17]!).toBeCloseTo(100, 6);
  });

  it('steps past the last design to the first and back again', () => {
    expect(stepTarget(23, 'next', 8)).toBe(24);
    expect(wrap(stepTarget(23, 'ArrowRight', 8), 8)).toBe(0);
    expect(wrap(stepTarget(16, 'prev', 8), 8)).toBe(7);
    expect(wrap(stepTarget(4, 'ArrowLeft', 4), 4)).toBe(3);
  });

  it('goes the shortest way round to the first and the last design', () => {
    // From the first design End is one step back; from the last one Home is one step on.
    expect(stepTarget(16, 'End', 8)).toBe(15);
    expect(stepTarget(23, 'Home', 8)).toBe(24);
    expect(stepTarget(18, 'Home', 8)).toBe(16);
    expect(stepTarget(18, 'End', 8)).toBe(15);
    expect(stepTarget(21, 'End', 8)).toBe(23);
    expect(stepTarget(16, 'Home', 8)).toBe(16);
    // Halfway round goes forward.
    expect(stepTarget(5, 'End', 4)).toBe(7);
  });

  const glidePresses = (count: number, sets: number, presses: number, lag: number) => {
    const total = (2 * sets + 1) * count;
    let aim: number | null = sets * count;
    let atScroll = sets * count;
    let expected = 0;
    for (let press = 0; press < presses; press += 1) {
      const move = press % 7 === 6 ? ('prev' as const) : ('next' as const);
      const shifted = recentreGlide(atScroll, aim, count, sets);
      atScroll = shifted.from;
      aim = shifted.aim;
      const from = aim ?? atScroll;
      aim = stepTarget(from, move, count);
      expected = wrap(expected + (move === 'prev' ? -1 : 1), count);
      expect(aim! % count).toBe(expected);
      expect(aim!).toBeGreaterThanOrEqual(count);
      expect(aim!).toBeLessThan(total - count);
      if (lag === 0) atScroll = aim;
      else atScroll = Math.max(count, Math.min(aim! - lag, total - count - 1));
    }
  };

  it('recentreGlide keeps fast presses inside the copy runway with and without scroll lag', () => {
    for (const count of [4, 8]) {
      for (const lag of [0, 2]) glidePresses(count, 2, 60, lag);
    }
  });

  it('keeps a place between cards as an index and a fraction across widths', () => {
    const wide = row(8, 3, 384);
    const narrow = row(8, 3, 248);
    const at = cardAt(wide, wide[27]! + 96);
    expect(at).toBeCloseTo(27.25, 9);
    expect(leftOf(narrow, at)).toBeCloseTo(narrow[27]! + 62, 9);
    expect(leftOf(wide, cardAt(wide, 5000))).toBeCloseTo(5000, 9);
    // Outside the row it carries on at the same pitch rather than stopping.
    expect(leftOf(narrow, -1)).toBe(-248);
    expect(cardAt([0], 300)).toBe(0);
  });

  it('adds enough sets for a long flick and the window past the last card', () => {
    const fine = (width: number, card: number, edge: number, period: number) =>
      copiesNeeded({ width, card, edge, period, coarse: false });
    // Four and eight cards, from 320 to 2560 px.
    expect(fine(320, 230.4, 16, 985.6)).toBe(4);
    expect(fine(320, 230.4, 16, 1971.2)).toBe(2);
    expect(fine(899, 232, 16, 1984)).toBe(3);
    expect(fine(1440, 336.47, 112, 2883.8)).toBe(3);
    expect(fine(2560, 336.47, 672, 1441.9)).toBe(8);
    // A finger flicks further; the count is capped all the same.
    expect(copiesNeeded({ width: 390, card: 232, edge: 16, period: 1984, coarse: true })).toBe(3);
    expect(copiesNeeded({ width: 390, card: 232, edge: 16, period: 100, coarse: true })).toBe(8);
    expect(fine(390, 232, 16, 0)).toBe(1);
  });
});

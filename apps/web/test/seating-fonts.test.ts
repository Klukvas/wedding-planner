import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Theme } from '../src/lib/floor/theme';

const load = vi.fn<(theme: Theme) => Promise<void>>();
const read = vi.fn<() => Theme>();
vi.mock('../src/lib/floor/theme', () => ({ loadCanvasFonts: load, readTheme: read }));

const theme = () => ({ display: 'Serif', numerals: 'Serif' }) as Theme;
const lining = async (t: Theme) => void (t.numerals = 'Lining, Serif');
const settled = () => new Promise((done) => setTimeout(done));

describe('canvas fonts', () => {
  beforeEach(() => {
    vi.resetModules();
    load.mockReset().mockImplementation(lining);
    read.mockReset().mockImplementation(theme);
    vi.stubGlobal('document', { fonts: {}, documentElement: {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lets a canvas paint at once when they were loaded ahead', async () => {
    const { requestCanvasFonts, withCanvasFonts } =
      await import('../src/components/seating/canvas/fonts');
    requestCanvasFonts();
    requestCanvasFonts();
    await settled();
    const mine = theme();
    const paint = vi.fn();
    withCanvasFonts(mine, paint);
    expect(paint).toHaveBeenCalledOnce();
    expect(mine.numerals).toBe('Lining, Serif');
    expect(load).toHaveBeenCalledOnce();
  });

  it('keeps the canvas waiting for fonts still on the way', async () => {
    let arrive = () => {};
    load.mockImplementationOnce(
      (t) => new Promise((done) => (arrive = () => void lining(t).then(done))),
    );
    const { requestCanvasFonts, withCanvasFonts } =
      await import('../src/components/seating/canvas/fonts');
    requestCanvasFonts();
    const paint = vi.fn();
    withCanvasFonts(theme(), paint);
    await settled();
    expect(paint).not.toHaveBeenCalled();
    arrive();
    await settled();
    expect(paint).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
  });

  it('tries again when the figures did not load', async () => {
    load.mockImplementationOnce(async () => {});
    const { requestCanvasFonts, withCanvasFonts } =
      await import('../src/components/seating/canvas/fonts');
    requestCanvasFonts();
    await settled();
    const mine = theme();
    const paint = vi.fn();
    withCanvasFonts(mine, paint);
    await settled();
    // Once without them, once more when the second try brought them.
    expect(paint).toHaveBeenCalledTimes(2);
    expect(mine.numerals).toBe('Lining, Serif');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not keep the plan back for a second failure', async () => {
    load.mockImplementationOnce(async () => {});
    load.mockImplementation(() => new Promise(() => {}));
    const { requestCanvasFonts, withCanvasFonts } =
      await import('../src/components/seating/canvas/fonts');
    requestCanvasFonts();
    await settled();
    const paint = vi.fn();
    withCanvasFonts(theme(), paint);
    await settled();
    expect(paint).toHaveBeenCalledOnce();
  });

  it('shows the plan without fonts that never answer', async () => {
    vi.useFakeTimers();
    load.mockImplementation(() => new Promise(() => {}));
    const { requestCanvasFonts, withCanvasFonts } =
      await import('../src/components/seating/canvas/fonts');
    requestCanvasFonts();
    const paint = vi.fn();
    withCanvasFonts(theme(), paint);
    await vi.advanceTimersByTimeAsync(2900);
    expect(paint).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(paint).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});

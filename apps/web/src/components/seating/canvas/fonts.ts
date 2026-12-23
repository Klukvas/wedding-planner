/**
 * The canvas paints nothing before its fonts are there. They are asked for as soon as the
 * editor's code arrives, before it has rendered anything, so that the wait does not add to the
 * opening.
 */
import { loadCanvasFonts, readTheme, type Theme } from '../../../lib/floor/theme';

let early: Promise<void> | null = null;
let loaded: Theme | null = null;

export function requestCanvasFonts(): void {
  // Nothing to load on the server, or where there is no font loading at all.
  if (early || typeof document === 'undefined' || !document.fonts) return;
  const theme = readTheme(document.documentElement);
  early = loadCanvasFonts(theme).then(
    () => {
      loaded = theme;
    },
    () => undefined,
  );
}

/** Takes over the fonts loaded ahead; false when `theme` still has to wait for them. */
function adopt(theme: Theme): boolean {
  // The face with lining figures is made once; without it the loading is tried again.
  if (!loaded || loaded.display !== theme.display || loaded.numerals === loaded.display) {
    return false;
  }
  theme.numerals = loaded.numerals;
  return true;
}

/**
 * Calls `then` once `theme` can be painted with: at once when the fonts are there already, so
 * that the first picture of the canvas is the plan and not an empty sheet.
 */
export function withCanvasFonts(theme: Theme, then: () => void): void {
  if (adopt(theme)) return then();
  void Promise.resolve(early).then(async () => {
    if (!adopt(theme)) await loadCanvasFonts(theme);
    then();
  });
}

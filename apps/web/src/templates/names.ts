import type { CSSProperties } from 'react';
import { longestWordEm, words } from '@/lib/fit';
import { METRICS } from '@/lib/fit-metrics';

/** From here on a name takes several lines, and the design size would push the card apart. */
const LONG_NAME = 24;
const SHRINK = 0.6;
/** Share of the window's height one line of a name may take. Long names take many lines. */
const LINE = 0.13;
const LONG_LINE = 0.048;

export const hasLongName = (partners: readonly string[]) =>
  partners.some((name) => name.length > LONG_NAME);

/**
 * The design size of the names on a card: smaller for very long ones, and on a short window so
 * a card filling half a desktop screen is not cut off.
 */
export function idealSize(
  partners: readonly string[],
  cqi: number,
  rem: number,
  longLine = LONG_LINE,
): string {
  const long = hasLongName(partners);
  const k = long ? SHRINK : 1;
  const line = long ? longLine : LINE;
  return `min(${cqi * k}cqi, ${rem * k}rem, calc(var(--screen-h, 100svh) * ${line}))`;
}

/**
 * The envelope's pocket falls towards the sides, so names this long need a smaller hand there. The
 * element around the envelope says so, which keeps the rule out of the guest's script.
 */
export const longInEnvelope = (first: string, second: string): true | undefined =>
  first.length + second.length > 33 || undefined;

/** A ticket signs in capitals, spread by this much of the size. */
const SPREAD = 0.08;

/**
 * The width of the couple's widest word in em of its display face, for places a stylesheet sets
 * a name in: it shrinks them with `min(size, room / var(--partners-em))` until the word stays
 * whole. The italic cut counts where the face has one, and capitals are measured apart.
 */
export function partnersStyle(partners: readonly string[], face: string): CSSProperties {
  const caps = partners.map((name) => name.toLocaleUpperCase());
  const letters = Math.max(1, ...caps.flatMap((name) => words(name).map((word) => word.length)));
  const italic = `${face}:italic`;
  return {
    '--partners-em': Math.max(
      longestWordEm(partners, face),
      italic in METRICS ? longestWordEm(partners, italic) : 0,
    ),
    '--partners-caps-em': longestWordEm(caps, face) + SPREAD * letters,
  } as CSSProperties;
}

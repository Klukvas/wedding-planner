/**
 * Long names on stationery: they break only at spaces and hyphens, and the display size shrinks
 * until the longest word fits. Computed on the server from the advance widths of the face, so
 * the page needs no script and nothing jumps once the font arrives.
 */
import { METRIC_CHARS, METRICS } from './fit-metrics';

const INDEX = new Map([...METRIC_CHARS].map((char, i) => [char, i]));
/** Kerning is ignored and the fallback face differs slightly; this keeps a margin. */
const SAFETY = 1.05;

/** Width of a text in em at the given face; unknown characters count as a wide letter. */
export function textEm(text: string, face: string): number {
  const widths = METRICS[face];
  let total = 0;
  for (const char of text) total += widths?.[INDEX.get(char) ?? -1] ?? 700;
  return total / 1000;
}

export const words = (text: string): string[] => text.split(/\s+|(?<=-)/).filter(Boolean);

export function longestWordEm(
  texts: readonly string[],
  face: string,
  indents: readonly number[] = [],
): number {
  const all = texts.flatMap((text, i) =>
    words(text).map((word) => textEm(word, face) * SAFETY + (indents[i] ?? 0)),
  );
  return Math.round(Math.max(1, ...all) * 1000) / 1000;
}

/**
 * CSS font-size: the design size, or smaller when the longest word would not fit `room`.
 * `ideal` and `room` are CSS length expressions such as "19cqi" or "100cqi - 80px".
 * `indents` are what a stylesheet sets before the text of the same index, in em of this size:
 * such lengths cannot be part of `room`, where `em` means the parent's size.
 */
export function fitFontSize(
  texts: readonly string[],
  face: string,
  { ideal, room, indents }: { ideal: string; room: string; indents?: readonly number[] },
): string {
  return `min(${ideal}, calc((${room}) / ${longestWordEm(texts, face, indents)}))`;
}

/** The same rule for drawings measured in pixels (link preview images). */
export function fitPixels(
  texts: readonly string[],
  face: string,
  { ideal, room }: { ideal: number; room: number },
): number {
  return Math.floor(Math.min(ideal, room / longestWordEm(texts, face)));
}

/** How many lines a text takes at a size, with the same break rule as the page. */
export function lineCount(text: string, face: string, size: number, room: number): number {
  const space = textEm(' ', face) * size;
  let lines = 1;
  let used = 0;
  for (const part of text.split(/(\s+|(?<=-))/)) {
    if (!part.trim()) continue;
    const width = textEm(part, face) * size * SAFETY;
    const gap = used === 0 || text.includes(`-${part}`) ? 0 : space;
    if (used > 0 && used + gap + width > room) {
      lines += 1;
      used = width;
    } else used += gap + width;
  }
  return lines;
}

/** Contrast rules shared by the guest pages, the cabinet editor and the design helper. */

/** WCAG AA for normal text. */
export const MIN_CONTRAST = 4.5;

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;

const toHex = (value: Rgb) =>
  `#${value.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** Mixes two colours; `share` is the part of `b`. */
export function mix(a: string, b: string, share: number): string {
  const [from, to] = [rgb(a), rgb(b)];
  return toHex(from.map((c, i) => c + (to[i]! - c) * share) as Rgb);
}

const worst = (color: string, grounds: readonly string[]) =>
  Math.min(...grounds.map((ground) => contrast(color, ground)));

/** WCAG AA for what is not text, such as the edge of a field. */
export const MIN_EDGE_CONTRAST = 3;

/** The closest shade of `color` that is readable on every ground, or null when none is. */
export function readable(
  color: string,
  grounds: readonly string[],
  min = MIN_CONTRAST,
): string | null {
  if (worst(color, grounds) >= min) return color;
  for (let share = 0.04; share <= 1.001; share += 0.04) {
    for (const toward of ['#000000', '#ffffff']) {
      const shade = mix(color, toward, share);
      if (worst(shade, grounds) >= min) return shade;
    }
  }
  return null;
}

export const isDarkPaper = (hex: string): boolean => luminance(hex) < 0.18;

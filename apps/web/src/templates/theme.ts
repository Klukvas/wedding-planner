import type { ThemeOverrides, ThemeTokens } from '@wp/core/contracts/site';

/** WCAG AA for normal text. */
export const MIN_CONTRAST = 4.5;

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;

const toHex = (value: Rgb) =>
  `#${value.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

function luminance(hex: string): number {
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

/** The closest shade of `color` that is readable on every ground, or null when none is. */
export function readable(color: string, grounds: readonly string[]): string | null {
  if (worst(color, grounds) >= MIN_CONTRAST) return color;
  for (let share = 0.04; share <= 1.001; share += 0.04) {
    for (const toward of ['#000000', '#ffffff']) {
      const shade = mix(color, toward, share);
      if (worst(shade, grounds) >= MIN_CONTRAST) return shade;
    }
  }
  return null;
}

const TEXT_TOKENS = ['ink', 'inkMuted', 'accent'] as const;

export interface ResolvedTheme {
  tokens: ThemeTokens;
  /** Colours that had to be darkened or lightened. */
  adjusted: (keyof ThemeTokens)[];
  /** True when no shade could work and the template's own colours were kept. */
  refused: boolean;
}

/** Applies colour overrides without ever producing unreadable text. */
export function resolveTheme(base: ThemeTokens, overrides: ThemeOverrides = {}): ResolvedTheme {
  const { fontPair: _fontPair, ...colors } = overrides;
  const tokens: ThemeTokens = { ...base, ...colors };
  const grounds = [tokens.bg, tokens.paper];
  const adjusted: (keyof ThemeTokens)[] = [];
  for (const key of TEXT_TOKENS) {
    const shade = readable(tokens[key], grounds);
    if (shade === null) return { tokens: base, adjusted: [], refused: true };
    if (shade !== tokens[key]) adjusted.push(key);
    tokens[key] = shade;
  }
  return { tokens, adjusted, refused: false };
}

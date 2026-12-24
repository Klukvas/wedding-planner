import type { ThemeOverrides, ThemeTokens } from '../contracts/site.js';
import {
  contrast,
  isDarkPaper,
  luminance,
  MIN_CONTRAST,
  MIN_EDGE_CONTRAST,
  mix,
  readable,
} from './color.js';

const TEXT_TOKENS = ['ink', 'inkMuted', 'accent'] as const;

/**
 * Some layouts lay a light card on a dark surround (or the reverse). No ink reads on both, so
 * there nothing is printed on the surround except in the paper colour.
 */
export const isFramed = ({ ink, bg }: ThemeTokens): boolean => contrast(ink, bg) < MIN_CONTRAST;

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
  const framed = isFramed(base);
  const grounds = framed ? [tokens.paper] : [tokens.bg, tokens.paper];
  const adjusted: (keyof ThemeTokens)[] = [];
  if (framed) {
    const surround = readable(tokens.bg, [tokens.paper]);
    if (surround === null) return { tokens: base, adjusted: [], refused: true };
    if (surround !== tokens.bg) adjusted.push('bg');
    tokens.bg = surround;
  }
  for (const key of TEXT_TOKENS) {
    const shade = readable(tokens[key], grounds);
    if (shade === null) return { tokens: base, adjusted: [], refused: true };
    if (shade !== tokens[key]) adjusted.push(key);
    tokens[key] = shade;
  }
  return { tokens, adjusted, refused: false };
}

/*
 * Grounds other than the paper are tints and shades of it. The couple's ink is readable on the
 * paper; a ground it stays readable on keeps black or white (whichever side the ink is on)
 * readable too, so a shade of any other colour can always be found for it. Where a tint would
 * break that, it is taken away from the ink instead.
 */
function groundsFor({ paper, ink }: ThemeTokens) {
  const lighter = luminance(ink) > luminance(paper);
  return {
    pole: lighter ? '#ffffff' : '#000000',
    ground: (wanted: string, share: number): string =>
      contrast(ink, wanted) >= MIN_CONTRAST
        ? wanted
        : mix(paper, lighter ? '#000000' : '#ffffff', share),
  };
}

const shade = (color: string, grounds: readonly string[], otherwise: string, min?: number) =>
  readable(color, grounds, min) ?? otherwise;

/** A band of the paper tinted with the accent, for the pages that have one. */
export function tintOf(tokens: ThemeTokens): string {
  const { paper, inkMuted, accent } = tokens;
  const tint = mix(paper, accent, 0.08);
  const holds = [tokens.ink, inkMuted, accent].every((c) => contrast(c, tint) >= MIN_CONTRAST);
  return holds ? tint : paper;
}

/** A browser blends a faded colour with its own rounding, which can cost some hundredths. */
const BLEND_MARGIN = 0.1;

/** Whether what a stylesheet draws at this share of the ink stays readable, on the card and around. */
export function mayFade(tokens: ThemeTokens, share: number): boolean {
  const { paper, ink, bg } = tokens;
  return [
    [paper, ink],
    [bg, isFramed(tokens) ? paper : ink],
  ].every(
    ([ground, color]) =>
      contrast(mix(ground!, color!, share), ground!) >= MIN_CONTRAST + BLEND_MARGIN,
  );
}

/*
 * The paper grain of the olive and letter stock is noise of one warm tone, on the card and around
 * it. It takes something from every contrast; this is that tone, and the share of it that all but
 * the odd pixel of the tile stays under.
 */
export const GRAIN_TONE = '#a0957c';
export const GRAIN_SHARE = 0.07;

/** Whether the words on grained paper stay readable; where they would not, the paper is plain. */
export function mayGrain(tokens: ThemeTokens): boolean {
  const { paper, ink, inkMuted, accent, bg } = tokens;
  const printed = [ink, inkMuted, accent];
  const faded = [0.78, 0.85].filter((share) => mayFade(tokens, share));
  return [
    [paper, printed],
    [bg, isFramed(tokens) ? [paper] : printed],
  ].every(([ground, colors]) => {
    const grained = mix(ground as string, GRAIN_TONE, GRAIN_SHARE);
    const [main] = colors as string[];
    return [...(colors as string[]), ...faded.map((share) => mix(grained, main!, share))].every(
      (color) => contrast(color, grained) >= MIN_CONTRAST,
    );
  });
}

/** What the answer form draws with besides the paper, the ink and the accent. */
export interface SheetColors {
  surface: string;
  surfaceSunken: string;
  textSecondary: string;
  textMuted: string;
  inkHover: string;
  accentSoft: string;
  /** The edge of a field: seen at 3:1, as WCAG asks of what is not text. */
  control: string;
  danger: string;
  dangerHover: string;
  dangerSoft: string;
  warn: string;
  warnSoft: string;
}

export function sheetColors(tokens: ThemeTokens): SheetColors {
  const { paper, ink, inkMuted, accent } = tokens;
  const dark = isDarkPaper(paper);
  const { pole, ground } = groundsFor(tokens);
  const surface = ground(dark ? mix(paper, ink, 0.06) : mix(paper, '#ffffff', 0.45), 0.06);
  const surfaceSunken = ground(mix(paper, ink, 0.08), 0.08);

  const status = (color: string, soft: string) => {
    const tint = ground(soft, 0.12);
    return { color: shade(color, [paper, surface, tint], pole), soft: tint };
  };
  const danger = dark
    ? status('#f3a593', mix(paper, '#f3a593', 0.12))
    : status('#95321f', '#f4e2dc');
  const warn = dark ? status('#e8c67e', mix(paper, '#e8c67e', 0.12)) : status('#74500c', '#f2e7cc');
  const inkHover = mix(ink, paper, 0.14);

  return {
    surface,
    surfaceSunken,
    textSecondary: shade(mix(ink, paper, 0.12), [paper, surface, surfaceSunken], ink),
    textMuted: shade(inkMuted, [paper, surface], ink),
    inkHover: contrast(paper, inkHover) >= MIN_CONTRAST ? inkHover : mix(ink, pole, 0.14),
    accentSoft: ground(mix(paper, accent, 0.12), 0.12),
    control: shade(mix(ink, paper, 0.42), [paper, surface], ink, MIN_EDGE_CONTRAST),
    danger: danger.color,
    dangerHover: shade(dark ? '#f7bcae' : '#7d2a1a', [paper], danger.color),
    dangerSoft: danger.soft,
    warn: warn.color,
    warnSoft: warn.soft,
  };
}

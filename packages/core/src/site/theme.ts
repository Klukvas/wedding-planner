import type { ThemeOverrides, ThemeTokens } from '../contracts/site.js';
import { contrast, MIN_CONTRAST, readable } from './color.js';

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

/**
 * Whitelist of self-hosted font families. A family may be listed only when the glyph test
 * confirms REQUIRED_GLYPHS in every one of its files.
 */
export const REQUIRED_GLYPHS = 'ąćęłńóśźżĄĆĘŁŃÓŚŹŻґєіїҐЄІЇ’';

export type FontRole = 'ui' | 'serif' | 'script' | 'display';

export interface FontFile {
  /** Path relative to the repository root. */
  path: string;
  weight: number;
  style: 'normal' | 'italic';
  unicodeRange?: string;
}

export interface FontFamily {
  key: string;
  family: string;
  role: FontRole;
  fallback: 'serif' | 'sans-serif' | 'cursive';
  files: readonly FontFile[];
}

export const FONT_WHITELIST: readonly FontFamily[] = [];

export type FontKey = string;

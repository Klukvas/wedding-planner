/** @font-face rules with the font files of the repository embedded as data URLs. */
import { readFileSync } from 'node:fs';
import { FONT_WHITELIST, type FontKey } from '@wp/config/fonts';
import { fromRoot } from '@wp/config/paths';

const cache = new Map<FontKey, string>();

function faces(key: FontKey): string {
  let css = cache.get(key);
  if (css === undefined) {
    const family = FONT_WHITELIST.find((f) => f.key === key)!;
    css = family.files
      .map((file) => {
        const data = readFileSync(fromRoot(file.path)).toString('base64');
        return `@font-face{font-family:'${family.family}';font-style:${file.style};font-weight:${file.weight};src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${file.unicodeRange}}`;
      })
      .join('\n');
    cache.set(key, css);
  }
  return css;
}

export const fontFaces = (keys: readonly FontKey[]): string =>
  [...new Set(keys)].map(faces).join('\n');

export interface FontStack {
  family: string;
  /** The lightest cut, for large display sizes. */
  weight: number;
  /** The cut closest to regular, for small text where hairlines would vanish. */
  textWeight: number;
  script: boolean;
}

/** The CSS name and the usable weights of a whitelisted family. */
export function fontStack(key: FontKey): FontStack {
  const family = FONT_WHITELIST.find((f) => f.key === key)!;
  const weights = family.files.filter((f) => f.style === 'normal').map((f) => f.weight);
  return {
    family: `'${family.family}', serif`,
    weight: Math.min(...weights),
    textWeight: weights.sort((a, b) => Math.abs(a - 400) - Math.abs(b - 400))[0]!,
    script: family.role === 'script',
  };
}

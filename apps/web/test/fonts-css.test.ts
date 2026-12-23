import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CABINET_FONTS, FONT_WHITELIST } from '@wp/config/fonts';
import { describe, expect, it } from 'vitest';
import { fontCss } from '../scripts/font-css.mjs';

const directory = fileURLToPath(new URL('../src/styles/fonts/', import.meta.url));
// The committed files are formatted, the generator's output is compared by content.
const bare = (css: string) => css.replace(/\s+/g, '');

describe('generated font styles', () => {
  const expected = fontCss(FONT_WHITELIST, CABINET_FONTS);

  it('are in step with the whitelist', () => {
    expect(readdirSync(directory).sort()).toEqual([...expected.keys()].sort());
    for (const [name, css] of expected) {
      expect(bare(readFileSync(directory + name, 'utf8')), name).toBe(bare(css));
    }
  });
});

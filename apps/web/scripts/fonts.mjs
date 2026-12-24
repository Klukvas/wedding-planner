// Generates src/styles/fonts/*.css from the whitelist in config/fonts.ts (build it first).
// With a directory of unpacked @fontsource packages (<dir>/<key>/package) it also copies the
// woff2 files into the repository: node scripts/fonts.mjs [packagesDir]
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CABINET_FONTS, FONT_WHITELIST } from '@wp/config/fonts';
import { fromRoot } from '@wp/config/paths';
import * as prettier from 'prettier';
import { fontCss } from './font-css.mjs';

const source = process.argv[2];
if (source) {
  for (const family of FONT_WHITELIST) {
    for (const file of family.files) {
      const name = file.path.split('/').pop();
      mkdirSync(join(fromRoot(file.path), '..'), { recursive: true });
      copyFileSync(join(source, family.key, 'package/files', name), fromRoot(file.path));
    }
  }
}

const out = fileURLToPath(new URL('../src/styles/fonts/', import.meta.url));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const [name, css] of fontCss(FONT_WHITELIST, CABINET_FONTS)) {
  const options = await prettier.resolveConfig(out + name);
  writeFileSync(out + name, await prettier.format(css, { ...options, filepath: out + name }));
}

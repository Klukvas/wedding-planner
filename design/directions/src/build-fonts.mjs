// Copies the woff2 subsets the mockups use out of @fontsource and writes css/fonts.css.
// Usage: FONTSOURCE=/path/to/node_modules/@fontsource node build-fonts.mjs
import fs from 'node:fs';
import path from 'node:path';

const base = process.env.FONTSOURCE;
if (!base) throw new Error('Set FONTSOURCE to a node_modules/@fontsource directory');
const want = {
  'golos-text': ['400', '500', '600'],
  'cormorant-garamond': ['400', '400-italic', '500'],
  'eb-garamond': ['400', '400-italic'],
  'oranienbaum': ['400'],
  'spectral': ['300', '300-italic'],
  'onest': ['400', '500', '600'],
  'noto-serif-display': ['300', '300-italic'],
  'yeseva-one': ['400'],
};
let css = '';
for (const [fam, styles] of Object.entries(want)) {
  for (const st of styles) {
    const src = fs.readFileSync(path.join(base, fam, `${st}.css`), 'utf8');
    for (const block of src.match(/\/\*[^*]*\*\/\s*@font-face\s*{[^}]*}/g)) {
      const m = block.match(/\/\*\s*([\w-]+?)-(\d{3})-(normal|italic)\s*\*\//);
      const sub = m[1].slice(fam.length + 1);
      if (!['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext'].includes(sub)) continue;
      const file = `${fam}-${sub}-${m[2]}-${m[3]}.woff2`;
      fs.copyFileSync(path.join(base, fam, 'files', file), path.join('fonts', file));
      css += block
        .replace(/src:[^;]+;/, `src: url('../fonts/${file}') format('woff2');`)
        .replace('font-display: swap', 'font-display: block') + '\n';
    }
  }
}
fs.writeFileSync('css/fonts.css', css);

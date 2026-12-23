/**
 * Link preview picture in the template's style. It is public (messengers fetch it without any
 * cookie), so it carries the couple's names and the date and nothing else.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TemplateKey } from '@wp/core/contracts/site';
import { ImageResponse } from 'next/og';
import type { TemplateLook } from '../scope';
import { LAYOUTS } from './layouts';
import { OG_SIZE } from './shared';

export { OG_SIZE };

interface Face {
  key: string;
  weight: 300 | 400;
  italic: boolean;
  subsets: readonly string[];
}

const ALL = ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext'];
const face = (key: string, italic = false, subsets = ALL, weight: 300 | 400 = 400): Face => ({
  key,
  weight,
  italic,
  subsets,
});

/** The default display face of each template; a preview ignores a chosen alternative. */
const FACES: Record<TemplateKey, Face> = {
  olive: face('cormorant-garamond', true),
  evening: face('oranienbaum'),
  poster: face('noto-serif-display', true, ALL, 300),
  lemon: face('yeseva-one'),
  letter: face('marck-script', false, ['latin', 'latin-ext', 'cyrillic']),
  ticket: face('tenor-sans', false, ['latin', 'latin-ext', 'cyrillic']),
  monogram: face('playfair-display', true, ['latin', 'latin-ext', 'cyrillic']),
  photo: face('forum'),
};

// The renderer reads WOFF, not WOFF2, so these files are kept beside the module.
const file = (name: string) =>
  readFile(join(process.cwd(), 'src/templates/og/fonts', `${name}.woff`));

async function fonts({ key, weight, italic, subsets }: Face) {
  const styles = italic ? (['normal', 'italic'] as const) : (['normal'] as const);
  return Promise.all(
    styles.flatMap((style) =>
      subsets.map(async (subset) => ({
        // Each script subset is a family of its own: the renderer falls back between
        // families, but keeps only one file per family, weight and style.
        name: subset,
        data: await file(`${key}-${subset}-${weight}-${style}`),
        weight,
        style,
      })),
    ),
  );
}

export async function previewImage({
  template,
  look,
  partners,
  connector,
  date,
}: {
  template: { key: TemplateKey };
  look: TemplateLook;
  partners: readonly [string, string];
  connector: string;
  /** YYYY-MM-DD */
  date: string;
}): Promise<ImageResponse> {
  const chosen = FACES[template.key];
  const Layout = LAYOUTS[template.key];
  return new ImageResponse(
    <div
      style={{ display: 'flex', fontFamily: chosen.subsets.join(', '), fontWeight: chosen.weight }}
    >
      {Layout({
        tokens: look.tokens,
        partners,
        connector,
        date,
        face: chosen.key,
        italic: chosen.italic,
      })}
    </div>,
    { ...OG_SIZE, fonts: await fonts(chosen) },
  );
}

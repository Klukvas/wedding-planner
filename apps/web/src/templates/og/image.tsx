/**
 * Link preview picture in the template's style. It is public (messengers fetch it without any
 * cookie), so it carries the couple's names and the date and nothing else.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { oliveBranch } from '@/components/botanical/olive';
import { fitPixels, lineCount, textEm } from '@/lib/fit';
import { UMBEL, UMBEL_VIEW } from '../evening/umbel';
import type { TemplateLook } from '../scope';
import type { InvitationTemplate } from '../types';

export const OG_SIZE = { width: 1200, height: 630 };

/** Drawing faces of the preview; a template without one borrows the first. */
const FACES: Record<string, { key: string; italic: boolean }> = {
  'cormorant-garamond': { key: 'cormorant-garamond', italic: true },
  oranienbaum: { key: 'oranienbaum', italic: false },
};
const SUBSETS = ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext'];

// The renderer reads WOFF, not WOFF2, so these files are kept beside the module.
const file = (name: string) =>
  readFile(join(process.cwd(), 'src/templates/og/fonts', `${name}.woff`));

// Each script subset is a family of its own: the renderer falls back between families, but
// keeps only one file per family, weight and style.
const FAMILY = SUBSETS.join(', ');

async function fonts(face: { key: string; italic: boolean }) {
  const styles = face.italic ? (['normal', 'italic'] as const) : (['normal'] as const);
  return Promise.all(
    styles.flatMap((style) =>
      SUBSETS.map(async (subset) => ({
        name: subset,
        data: await file(`${face.key}-${subset}-400-${style}`),
        weight: 400 as const,
        style,
      })),
    ),
  );
}

const drawing = (width: number, height: number, color: string, stroke: number, body: string) =>
  `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`,
  ).toString('base64')}`;

export async function previewImage({
  template,
  look,
  partners,
  connector,
  date,
}: {
  template: InvitationTemplate;
  look: TemplateLook;
  partners: readonly [string, string];
  connector: string;
  /** YYYY-MM-DD */
  date: string;
}): Promise<ImageResponse> {
  const face = FACES[look.display] ?? FACES['cormorant-garamond']!;
  const { tokens } = look;
  const split = template.layout === 'split';
  const [year, month, day] = date.split('-');
  const room = split ? 700 : 1020;
  const oneLine = `${partners[0]} ${connector} ${partners[1]}`;
  const single = !split && textEm(oneLine, face.key) * 92 <= room;
  let size = single ? 92 : fitPixels(partners, face.key, { ideal: split ? 116 : 96, room });
  // Names that wrap are set smaller until the whole stack fits the picture's height.
  const height = () =>
    partners.reduce((sum, text) => sum + lineCount(text, face.key, size, room), 0.6) * size * 1.02;
  while (!single && size > 32 && height() > (split ? 390 : 300)) size -= 2;
  const small = Math.round(size * 0.46);
  const branch = !single && height() > 240 ? 360 : 560;
  const italic = face.italic ? 'italic' : 'normal';

  const name = (text: string) => (
    <div
      style={{
        display: 'flex',
        maxWidth: room,
        justifyContent: split ? 'flex-start' : 'center',
        textAlign: split ? 'left' : 'center',
        fontSize: size,
        lineHeight: 1.02,
      }}
    >
      {text}
    </div>
  );
  const joiner = (
    <div style={{ fontSize: small, fontStyle: italic, color: tokens.accent, margin: '0 18px' }}>
      {connector}
    </div>
  );

  return new ImageResponse(
    <div
      style={{
        display: 'flex',
        width: '100%',
        height: '100%',
        padding: 26,
        background: split ? tokens.paper : tokens.bg,
        color: tokens.ink,
        fontFamily: FAMILY,
      }}
    >
      <div
        style={{
          display: 'flex',
          position: 'relative',
          width: '100%',
          height: '100%',
          flexDirection: 'column',
          alignItems: split ? 'flex-start' : 'center',
          justifyContent: split ? 'flex-end' : 'center',
          padding: split ? '40px 56px' : 24,
          background: tokens.paper,
          border: `2px solid ${tokens.rule}`,
        }}
      >
        {split ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            alt=""
            width={420}
            height={600}
            style={{ position: 'absolute', right: 10, top: -8 }}
            src={drawing(UMBEL_VIEW.width, UMBEL_VIEW.height, tokens.accent, 1.1, UMBEL)}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            alt=""
            width={branch}
            height={Math.round(branch * 0.29)}
            style={{ marginBottom: 22, flexShrink: 0 }}
            src={drawing(
              520,
              150,
              tokens.accent,
              1.1,
              oliveBranch({ width: 520, height: 150, seed: 7, leaves: 17, fruits: 5 }),
            )}
          />
        )}
        {single ? (
          <div style={{ display: 'flex', alignItems: 'center', fontSize: size }}>
            {partners[0]}
            {joiner}
            {partners[1]}
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: split ? 'flex-start' : 'center',
            }}
          >
            {name(partners[0])}
            {joiner}
            {name(partners[1])}
          </div>
        )}
        <div
          style={{
            display: 'flex',
            marginTop: 30,
            padding: '10px 28px',
            borderTop: `1px solid ${tokens.rule}`,
            borderBottom: `1px solid ${tokens.rule}`,
            fontSize: 36,
            letterSpacing: 4,
            color: tokens.inkMuted,
          }}
        >
          {`${day} · ${month} · ${year}`}
        </div>
      </div>
    </div>,
    { ...OG_SIZE, fonts: await fonts(face) },
  );
}

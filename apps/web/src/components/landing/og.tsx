/** The link preview of the public pages: a sheet of stationery with the promise on it. */
/* eslint-disable @next/next/no-img-element -- drawn by the image renderer, not a browser */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { oliveBranch } from '@/components/botanical/olive';
import { drawing, OG_SIZE } from '@/templates/og/shared';

const SUBSETS = ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext'];

/** The renderer reads no CSS: copies of tokens.css, kept equal by public-palette.test.ts. */
export const PREVIEW_COLORS = {
  bg: '#cfdfe8',
  paper: '#ffffff',
  line: '#b3c4cd',
  ink: '#1f2326',
  muted: '#4c595f',
  branch: '#6d2a3c',
} as const;

// The renderer keeps one file per family, so each script subset is a family of its own.
const fonts = () =>
  Promise.all(
    SUBSETS.map(async (subset) => ({
      name: subset,
      weight: 400 as const,
      style: 'normal' as const,
      data: await readFile(
        join(
          process.cwd(),
          'src/templates/og/fonts',
          `cormorant-garamond-${subset}-400-normal.woff`,
        ),
      ),
    })),
  );

export async function landingPreview(locale: Locale): Promise<ImageResponse> {
  const t = await getTranslations({ locale, namespace: 'landing' });
  return new ImageResponse(
    <div
      style={{
        display: 'flex',
        ...OG_SIZE,
        padding: 26,
        background: PREVIEW_COLORS.bg,
        color: PREVIEW_COLORS.ink,
        fontFamily: SUBSETS.join(', '),
      }}
    >
      <div
        style={{
          display: 'flex',
          width: '100%',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: PREVIEW_COLORS.paper,
          border: `2px solid ${PREVIEW_COLORS.line}`,
        }}
      >
        <img
          alt=""
          width={460}
          height={133}
          src={drawing(
            520,
            150,
            PREVIEW_COLORS.branch,
            1.1,
            oliveBranch({ width: 520, height: 150, seed: 21, leaves: 17, fruits: 5 }),
          )}
        />
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            maxWidth: 940,
            marginTop: 30,
            textAlign: 'center',
            fontSize: 88,
            lineHeight: 1.02,
            // Keeps the last line from being a single word.
            textWrap: 'balance',
          }}
        >
          {t('title')}
        </div>
        <div style={{ display: 'flex', marginTop: 30, fontSize: 34, color: PREVIEW_COLORS.muted }}>
          {`${getBrand().name} · ${t('meta.ogKicker')}`}
        </div>
      </div>
    </div>,
    { ...OG_SIZE, fonts: await fonts() },
  );
}

import { readFileSync } from 'node:fs';
import type { StudioBrandDto } from '@wp/core/contracts/studio';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BrandPreview } from '../src/components/studio/brand/preview.js';
import { previewBrand } from '../src/components/studio/brand/preview-brand.js';
import { contrast } from '../src/templates/theme.js';

// The app's path alias is not set up for the test runner.
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/components/access/accent', () => import('../src/components/access/accent.js'));
vi.mock('@/components/access/brand-mark', () => ({
  BrandMark: ({ brand }: { brand: { name: string } }) => createElement('b', null, brand.name),
}));
vi.mock('@/components/botanical/sprig', () => ({ Sprig: () => null }));
vi.mock('@/components/ui/meter', () => ({ Meter: () => null }));

const stored = (available: boolean): StudioBrandDto => ({
  accentColor: '#2f4f4f',
  logoUrl: '/api/v1/public/brand-logos/1',
  subdomain: null,
  available,
  domain: 'example.test',
  effective: {
    source: available ? 'studio' : 'neutral',
    name: available ? 'Kvity' : 'Product',
    logoUrl: null,
    accentColor: null,
    website: null,
    poweredBy: !available,
  },
});
const draft = { name: 'Kvity', logoUrl: 'blob:new', accentColor: '#553311' };

describe('the brand preview', () => {
  it('shows the studio as typed, without a credit, where the plan includes branding', () => {
    expect(previewBrand(stored(true), draft)).toEqual({ ...draft, poweredBy: false });
  });

  it('shows nothing of the studio where guests will see the neutral look', () => {
    expect(previewBrand(stored(false), draft)).toBeNull();
  });
});

describe('the cabinet miniature', () => {
  const html = (accentColor: string | null) =>
    renderToStaticMarkup(
      createElement(BrandPreview, {
        brand: accentColor ? { name: 'Kvity', logoUrl: null, accentColor, poweredBy: true } : null,
        product: 'Product',
      }),
    );
  /** The menu column: from the dark tone to the start of the content column. */
  const menu = (markup: string) => markup.slice(markup.indexOf('tone-dark'), markup.indexOf('p-4'));

  it('draws the menu as the real cabinet does: dark tone, plate on the current item', () => {
    const shell = readFileSync(
      new URL('../src/components/shell/cabinet-shell.tsx', import.meta.url),
      'utf8',
    );
    expect(shell).toContain('tone-dark sticky');
    expect(shell).toContain('aria-[current=page]:bg-plate');
    const side = menu(html(null));
    expect(side).toContain('bg-plate');
    expect(side).toContain('text-plate-text');
    expect(side).not.toMatch(/\bbg-surface\b/);
  });

  it('keeps the brand mark and credit inside the dark menu, under the studio colour', () => {
    const markup = html('#225588');
    expect(markup).toMatch(/style="[^"]*--palette-dark:[^"]*--palette-plate:/);
    const side = menu(markup);
    expect(side).toContain('Kvity');
    expect(side).toContain('poweredBy');
  });

  it('reads on the default dark menu', () => {
    const tokens = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
    const value = (name: string) =>
      new RegExp(`--color-${name}: (#[0-9a-f]{6});`).exec(tokens)?.[1] ?? '';
    const ground = value('dark');
    expect(contrast(value('on-dark'), ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(value('on-dark-muted'), ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(value('dark'), value('rose'))).toBeGreaterThanOrEqual(4.5);
  });
});

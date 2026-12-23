import { describe, expect, it } from 'vitest';
import { guestSiteSchema } from '../src/contracts/site.js';
import type { BrandDto } from '../src/contracts/studio.js';
import { brandedSite, siteBrand } from '../src/site/brand.js';
import { contrast } from '../src/site/color.js';
import { TEMPLATE_THEMES } from '../src/site/templates.js';
import { resolveTheme } from '../src/site/theme.js';

const studio: BrandDto = {
  source: 'studio',
  name: 'Студія Квіт',
  logoUrl: '/api/v1/public/brand-logos/x',
  accentColor: '#ffee00',
  website: 'https://kvit.example.com',
  poweredBy: false,
};
const site = guestSiteSchema.parse({ templateKey: 'olive' });

describe('studio brand on guest pages', () => {
  it('signs the page and keeps the accent readable', () => {
    const branded = brandedSite(site, siteBrand(studio));
    expect(branded.brand).toMatchObject({ name: 'Студія Квіт', poweredBy: false });
    const { tokens } = resolveTheme(TEMPLATE_THEMES.olive.palettes[0].tokens, branded.tokens);
    expect(tokens.accent).not.toBe(TEMPLATE_THEMES.olive.palettes[0].tokens.accent);
    expect(contrast(tokens.accent, tokens.paper)).toBeGreaterThanOrEqual(4.5);
  });

  it('leaves the couple’s own accent alone', () => {
    const own = { ...site, tokens: { accent: '#224466' } };
    expect(brandedSite(own, siteBrand(studio)).tokens).toEqual({ accent: '#224466' });
  });

  it('keeps the product brand when there is no studio', () => {
    expect(brandedSite(site, siteBrand({ ...studio, source: 'neutral' }))).toBe(site);
    expect(siteBrand({ ...studio, website: 'javascript:alert(1)' })?.website).toBeUndefined();
  });
});

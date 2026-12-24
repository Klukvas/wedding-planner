import type { StudioBrandDto } from '@wp/core/contracts/studio';
import { describe, expect, it } from 'vitest';
import { previewBrand } from '../src/components/studio/brand/preview-brand.js';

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

import type { StudioBrandDto } from '@wp/core/contracts/studio';

export interface PreviewBrand {
  name: string;
  logoUrl: string | null;
  accentColor: string | null;
  poweredBy: boolean;
}

/**
 * What the pictures show: what couples and guests would get on saving. Without branding in the
 * plan that is the neutral look (null), whatever is stored or typed.
 */
export function previewBrand(
  brand: StudioBrandDto,
  draft: Omit<PreviewBrand, 'poweredBy'>,
): PreviewBrand | null {
  return brand.available ? { ...draft, poweredBy: brand.effective.poweredBy } : null;
}

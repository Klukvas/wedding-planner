/** How a studio's brand reaches the pages a wedding shows its guests. */
import type { GuestSiteDto, SiteBrand } from '../contracts/site.js';
import type { BrandDto } from '../contracts/studio.js';
import { TEMPLATE_THEMES } from './templates.js';
import { resolveTheme } from './theme.js';

/** Null for the product's own brand, which pages show without being told. */
export function siteBrand(brand: BrandDto): SiteBrand | null {
  if (brand.source !== 'studio') return null;
  return {
    name: brand.name,
    logoUrl: brand.logoUrl ?? undefined,
    website: brand.website?.startsWith('https://') ? brand.website : undefined,
    accentColor: brand.accentColor ?? undefined,
    poweredBy: brand.poweredBy,
  };
}

/**
 * The site with the studio's signature. Its accent applies only where the couple chose none, and
 * through the template's own contrast rules.
 */
export function brandedSite(site: GuestSiteDto, signed: SiteBrand | null): GuestSiteDto {
  if (!signed) return site;
  const accent = signed.accentColor;
  const base = TEMPLATE_THEMES[site.templateKey].palettes[0].tokens;
  const tokens = { ...site.tokens, accent };
  const usable =
    !site.tokens.accent &&
    /^#[0-9a-f]{6}$/i.test(accent ?? '') &&
    !resolveTheme(base, tokens).refused;
  return { ...site, brand: signed, tokens: usable ? tokens : site.tokens };
}

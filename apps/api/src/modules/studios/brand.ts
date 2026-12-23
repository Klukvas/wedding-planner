/** The one place that decides which brand a wedding or a login page shows. */
import type { BrandDto } from '@wp/core/contracts/studio';
import type { DbClient, Studio } from '@wp/db';
import type { AppConfig } from '../../config/env.js';
import type { Plans } from '../../infra/plans.js';

export interface BrandContext {
  db: DbClient;
  plans: Plans;
  config: AppConfig;
}

export const logoUrl = (fileId: string | null): string | null =>
  fileId ? `/api/v1/public/brand-logos/${fileId}` : null;

export const neutralBrand = (config: AppConfig): BrandDto => ({
  source: 'neutral',
  name: config.brand.name,
  logoUrl: null,
  accentColor: null,
  website: null,
  poweredBy: true,
});

/**
 * The studio's own brand only while an active subscription includes branding; a lapse or a
 * downgrade falls back to the neutral one without touching the stored settings.
 */
export async function studioBrand(context: BrandContext, studio: Studio): Promise<BrandDto> {
  const { plans, config, db } = context;
  if (!config.features.studioBranding) return neutralBrand(config);
  const plan = await plans.forStudio(studio.id, db);
  if (!plan?.features.studioBranding) return neutralBrand(config);
  return {
    source: 'studio',
    name: studio.name,
    logoUrl: logoUrl(studio.logoFileId),
    accentColor: studio.accentColor,
    website: studio.website,
    poweredBy: !plan.features.hidePoweredBy,
  };
}

export async function weddingBrand(context: BrandContext, weddingId: string): Promise<BrandDto> {
  const link = await context.db.weddingStudioLink.findFirst({
    where: { weddingId, unlinkedAt: null },
    include: { studio: true },
  });
  return link?.studio ? studioBrand(context, link.studio) : neutralBrand(context.config);
}

import 'server-only';
import { getBrand } from '@wp/config/brand';
import type { BrandDto } from '@wp/core/contracts/studio';
import { headers } from 'next/headers';
import { cache } from 'react';
import { apiGet } from '@/lib/server/api';

/** The studio whose subdomain the page was opened on; null on the product's own addresses. */
export const subdomainBrand = cache(async (): Promise<BrandDto | null> => {
  const host = (await headers()).get('host')?.split(':')[0]?.toLowerCase();
  const suffix = `.${getBrand().domain.toLowerCase()}`;
  if (!host?.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  if (!/^[a-z0-9-]+$/.test(label)) return null;
  // Branding is decoration: sign-in must work when it cannot be read.
  const brand = await apiGet<BrandDto>(`/public/brand/${label}`).catch(() => null);
  return brand?.source === 'studio' ? brand : null;
});

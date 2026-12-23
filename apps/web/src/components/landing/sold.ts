import 'server-only';
import { PLAN_SEED, type PlanSeed } from '@wp/config/plans';
import type { PricingDto } from '@wp/core/contracts/billing';
import { cache } from 'react';
import { apiGet } from '@/lib/server/api';

/**
 * The plans and prices the API sells, so a page quotes what will be charged. While the API is
 * away the seed stands in: nothing can be bought then, and the public page must still open.
 */
export const soldPlans = cache(async (): Promise<readonly PlanSeed[]> => {
  try {
    const { plans } = await apiGet<PricingDto>('/billing/prices');
    return PLAN_SEED.map((seed) => {
      const live = plans.find((plan) => plan.key === seed.key);
      if (!live) return seed;
      const { limits, features, prices } = live;
      return { ...seed, limits, prices, features: features as unknown as PlanSeed['features'] };
    });
  } catch {
    return PLAN_SEED;
  }
});

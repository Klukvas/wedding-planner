import { PLAN_SEED, type PlanSeed } from '@wp/config/plans';
import type { PricingDto } from '@wp/core/contracts/billing';

/** Configuration can fill in missing plan details, but only the API can quote a price. */
export function soldPlans(pricing: PricingDto | null) {
  const salesEnabled = pricing?.salesEnabled === true;
  const plans: PlanSeed[] = PLAN_SEED.map((seed) => {
    const offer = pricing?.plans?.find((item) => item.key === seed.key);
    return {
      ...seed,
      limits: offer?.limits ?? seed.limits,
      features: { ...seed.features, ...offer?.features },
      prices: salesEnabled && Array.isArray(offer?.prices) ? offer.prices : [],
    };
  });
  const missing = plans.some(
    (plan) =>
      plan.key !== 'couple_free' &&
      !plan.prices.some(
        (price) => price.interval === (plan.audience === 'couple' ? 'once' : 'month'),
      ),
  );
  const state = !pricing ? 'down' : !salesEnabled ? 'off' : missing ? 'partial' : 'on';
  return {
    state,
    salesEnabled,
    studioAccess: salesEnabled ? 'open' : pricing ? 'closed' : 'unknown',
    plans,
    full: plans.some((p) => p.key === 'couple_full' && p.prices.some((v) => v.interval === 'once')),
    studios: plans.some((p) => p.audience === 'studio' && p.prices.length > 0),
  } as const;
}

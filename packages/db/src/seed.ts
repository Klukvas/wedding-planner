import { PLAN_SEED, type PlanSeed } from '@wp/config/plans';
import type { PrismaClient, Prisma } from './generated/client.js';

/** The setting that holds a price's product id at Creem, e.g. CREEM_PRODUCT_COUPLE_FULL_USD_ONCE. */
export const productEnvName = (plan: PlanSeed, price: PlanSeed['prices'][number]) =>
  `CREEM_PRODUCT_${plan.key}_${price.currency}_${price.interval}`.toUpperCase();

/**
 * Inserts missing plans and prices and never touches existing numbers. Provider product ids
 * come from the environment, because they differ between test and live accounts. Under
 * PAYMENTS_DRIVER=creem every seeded price takes its setting, and an unset one clears the id:
 * a test product left over after the switch to live must not stay on sale. Under the other
 * drivers only set values are written. Rows dropped from the seed keep their ids; they are
 * never offered anyway.
 */
export async function seedPlans(
  db: PrismaClient,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  await db.plan.createMany({
    data: PLAN_SEED.map((plan) => ({
      key: plan.key,
      audience: plan.audience,
      limits: plan.limits as unknown as Prisma.InputJsonValue,
      features: plan.features as unknown as Prisma.InputJsonValue,
      sortOrder: plan.sortOrder,
    })),
    skipDuplicates: true,
  });
  await db.planPrice.createMany({
    data: PLAN_SEED.flatMap((plan) =>
      plan.prices.map((price) => ({ planKey: plan.key, ...price })),
    ),
    skipDuplicates: true,
  });
  const creem = env.PAYMENTS_DRIVER === 'creem';
  for (const plan of PLAN_SEED) {
    for (const price of plan.prices) {
      const providerProductId = env[productEnvName(plan, price)]?.trim() || null;
      if (!providerProductId && !creem) continue;
      await db.planPrice.update({
        where: {
          planKey_currency_interval: {
            planKey: plan.key,
            currency: price.currency,
            interval: price.interval,
          },
        },
        data: { providerProductId },
      });
    }
  }
}

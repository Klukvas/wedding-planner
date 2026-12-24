import { PLAN_SEED, type PlanSeed } from '@wp/config/plans';
import type { PrismaClient, Prisma } from './generated/client.js';

const productEnvName = (plan: PlanSeed, price: PlanSeed['prices'][number]) =>
  `CREEM_PRODUCT_${plan.key}_${price.currency}_${price.interval}`.toUpperCase();

/**
 * Inserts missing plans and prices and never touches existing numbers. Provider product ids
 * come from the environment when set, because they differ between test and live accounts.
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
  for (const plan of PLAN_SEED) {
    for (const price of plan.prices) {
      const providerProductId = env[productEnvName(plan, price)];
      if (!providerProductId) continue;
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

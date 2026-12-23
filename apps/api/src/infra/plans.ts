import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { PlanFeatures, PlanKey, PlanLimits } from '@wp/config/plans';
import {
  activeSubscription,
  effectiveWeddingPlan,
  fitsLimit,
  type EffectivePlan,
} from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import { fromDbDate } from '@wp/core/time';
import type { Db, DbClient } from '@wp/db';
import { DB } from './tokens.js';

export interface PlanData {
  key: PlanKey;
  limits: PlanLimits;
  features: PlanFeatures;
}

export interface WeddingPlan extends EffectivePlan, PlanData {
  key: EffectivePlan['key'];
}

@Injectable()
export class Plans {
  private cache: { at: number; plans: Map<string, PlanData> } | undefined;

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Numbers come from the database so the owner can change them without a release. */
  async get(key: PlanKey): Promise<PlanData> {
    const fresh = this.cache && Date.now() - this.cache.at < LIMITS.planCacheSeconds * 1000;
    if (!fresh) {
      const rows = await this.db.plan.findMany();
      this.cache = {
        at: Date.now(),
        plans: new Map(
          rows.map((row) => [
            row.key,
            {
              key: row.key as PlanKey,
              limits: row.limits as unknown as PlanLimits,
              features: row.features as unknown as PlanFeatures,
            },
          ]),
        ),
      };
    }
    const plan = this.cache!.plans.get(key);
    if (!plan) throw new Error(`Plan "${key}" is missing: run db:seed`);
    return plan;
  }

  clearCache(): void {
    this.cache = undefined;
  }

  async forWedding(weddingId: string, client: DbClient = this.db): Promise<WeddingPlan> {
    const now = new Date();
    const wedding = await client.wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: {
        date: true,
        timezone: true,
        payments: { where: { status: 'paid', planKey: 'couple_full' }, select: { id: true } },
        studioLinks: {
          select: {
            linkedAt: true,
            unlinkedAt: true,
            fullAccessAtUnlink: true,
            studio: { select: { subscriptions: true } },
          },
        },
      },
    });
    const link = wedding.studioLinks.find((l) => l.unlinkedAt === null);
    const subscriptions = (link?.studio.subscriptions ?? []).map((s) => ({
      ...s,
      planKey: s.planKey as PlanKey,
    }));
    const effective = effectiveWeddingPlan({
      now,
      weddingDate: fromDbDate(wedding.date),
      timezone: wedding.timezone,
      purchased: wedding.payments.length > 0,
      studio: link
        ? {
            subscriptionActive: activeSubscription(subscriptions, now) !== null,
            coveredDuringLink: subscriptions.some(
              (s) =>
                s.status !== 'incomplete' &&
                s.currentPeriodEnd !== null &&
                s.currentPeriodEnd > link.linkedAt,
            ),
          }
        : null,
      fullAccessAtUnlink: wedding.studioLinks.some(
        (l) => l.unlinkedAt !== null && l.fullAccessAtUnlink,
      ),
    });
    const data = await this.get(effective.key);
    return { ...data, ...effective };
  }

  /** The plan of the studio's active subscription, or null when it has none. */
  async forStudio(studioId: string, client: DbClient = this.db): Promise<PlanData | null> {
    const subscriptions = await client.studioSubscription.findMany({ where: { studioId } });
    const active = activeSubscription(
      subscriptions.map((s) => ({ ...s, planKey: s.planKey as PlanKey })),
      new Date(),
    );
    return active ? this.get(active.planKey) : null;
  }

  async assertFeature(weddingId: string, feature: keyof PlanFeatures): Promise<void> {
    const plan = await this.forWedding(weddingId);
    if (!plan.features[feature]) {
      throw new AppError('feature_unavailable', 'Not included in the plan', { feature });
    }
  }

  /** Call inside a transaction that holds a lock, so parallel requests cannot overshoot. */
  assertWithinLimit(limit: number | null, used: number, name: string, add = 1): void {
    if (!fitsLimit(limit, used, add)) {
      throw new AppError('plan_limit_reached', 'Plan limit reached', { limit, name });
    }
  }
}

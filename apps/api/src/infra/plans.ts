import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { PlanFeatures, PlanKey, PlanLimits } from '@wp/config/plans';
import {
  activeSubscription,
  effectiveWeddingPlan,
  fitsLimit,
  type EffectivePlan,
  type SubscriptionFacts,
} from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import { fromDbDate, isActiveWedding, isArchived, type LocalDate } from '@wp/core/time';
import type { Db, DbClient, Prisma, StudioSubscription } from '@wp/db';
import { CronRegistry } from './cron-registry.js';
import { DB } from './tokens.js';

export interface PlanData {
  key: PlanKey;
  limits: PlanLimits;
  features: PlanFeatures;
}

export interface WeddingPlan extends EffectivePlan, PlanData {
  key: EffectivePlan['key'];
}

const facts = (subscriptions: StudioSubscription[]): SubscriptionFacts[] =>
  subscriptions.map((s) => ({ ...s, planKey: s.planKey as PlanKey }));

@Injectable()
export class Plans implements OnModuleInit {
  private cache: { at: number; plans: Map<string, PlanData> } | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly cron: CronRegistry,
  ) {}

  onModuleInit(): void {
    // Cover must be noticed even for a wedding nobody opens while the subscription runs.
    this.cron.register('studio-cover', (now) => this.recordStudioCover(now));
  }

  /**
   * Marks active links whose studio has an active subscription right now. Run it in the
   * transaction of a subscription change and before ending a link.
   */
  async recordStudioCover(
    now: Date = new Date(),
    studioId?: string,
    client: DbClient = this.db,
  ): Promise<void> {
    const links = await client.weddingStudioLink.findMany({
      where: { unlinkedAt: null, fullProvidedAt: null, studioId },
      select: { id: true, studio: { select: { subscriptions: true } } },
    });
    const covered = links
      .filter((l) => activeSubscription(facts(l.studio?.subscriptions ?? []), now) !== null)
      .map((l) => l.id);
    if (covered.length === 0) return;
    await client.weddingStudioLink.updateMany({
      where: { id: { in: covered }, unlinkedAt: null, fullProvidedAt: null },
      data: { fullProvidedAt: now },
    });
  }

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
            id: true,
            fullProvidedAt: true,
            unlinkedAt: true,
            fullAccessAtUnlink: true,
            studio: { select: { subscriptions: true } },
          },
        },
      },
    });
    const link = wedding.studioLinks.find((l) => l.unlinkedAt === null);
    const subscriptionActive =
      activeSubscription(facts(link?.studio?.subscriptions ?? []), now) !== null;
    if (link && subscriptionActive && !link.fullProvidedAt) {
      await client.weddingStudioLink.updateMany({
        where: { id: link.id, fullProvidedAt: null },
        data: { fullProvidedAt: now },
      });
    }
    const effective = effectiveWeddingPlan({
      now,
      weddingDate: fromDbDate(wedding.date),
      timezone: wedding.timezone,
      purchased: wedding.payments.length > 0,
      studio: link ? { subscriptionActive, coveredDuringLink: link.fullProvidedAt !== null } : null,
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
    const active = activeSubscription(facts(subscriptions), new Date());
    return active ? this.get(active.planKey) : null;
  }

  async assertFeature(weddingId: string, feature: keyof PlanFeatures): Promise<void> {
    const plan = await this.forWedding(weddingId);
    if (!plan.features[feature]) {
      throw new AppError('feature_unavailable', 'Not included in the plan', { feature });
    }
  }

  /**
   * A corrected date can bring an archived wedding back to life, so the active-wedding quota of
   * its owners is checked again. Call inside the transaction that writes the date, before the
   * write; the owner rows stay locked until it commits.
   */
  async assertReschedule(
    tx: DbClient,
    weddingId: string,
    next: { date: LocalDate; timezone?: string },
  ): Promise<void> {
    const now = new Date();
    const owners = await tx.wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: {
        members: { where: { role: 'couple' }, select: { userId: true } },
        studioLinks: { where: { unlinkedAt: null }, select: { studioId: true } },
      },
    });
    const userIds = owners.members.map((m) => m.userId).sort();
    const studioId = owners.studioLinks[0]?.studioId;
    // The same rows that wedding creation locks, in a fixed order.
    for (const id of userIds)
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${id} FOR UPDATE`;
    if (studioId) await tx.$queryRaw`SELECT 1 FROM "Studio" WHERE "id" = ${studioId} FOR UPDATE`;

    const current = await tx.wedding.findUniqueOrThrow({
      where: { id: weddingId },
      select: { date: true, timezone: true },
    });
    const timezone = next.timezone ?? current.timezone;
    if (isArchived(next.date, timezone, now)) {
      throw new AppError('validation_failed', 'The date is already archived', {
        fields: [{ path: 'date', message: 'date_archived' }],
      });
    }
    if (isActiveWedding(fromDbDate(current.date), current.timezone, now)) return;

    const assertRoom = async (where: Prisma.WeddingWhereInput, limit: number | null) => {
      const others = await tx.wedding.findMany({
        where: { ...where, id: { not: weddingId } },
        select: { date: true, timezone: true },
      });
      const active = others.filter((w) => isActiveWedding(fromDbDate(w.date), w.timezone, now));
      this.assertWithinLimit(limit, active.length, 'weddings');
    };
    const { limits } = await this.get('couple_free');
    for (const userId of userIds) {
      await assertRoom({ members: { some: { userId, role: 'couple' } } }, limits.maxActiveWeddings);
    }
    // A lapsed studio must not stop the couple from fixing their own date.
    const studioPlan = studioId ? await this.forStudio(studioId, tx) : null;
    if (studioId && studioPlan) {
      await assertRoom(
        { studioLinks: { some: { studioId, unlinkedAt: null } } },
        studioPlan.limits.maxActiveWeddings,
      );
    }
  }

  async assertStudioFeature(
    studioId: string,
    feature: keyof PlanFeatures,
    client: DbClient = this.db,
  ): Promise<PlanData> {
    const plan = await this.forStudio(studioId, client);
    if (!plan?.features[feature]) {
      throw new AppError('feature_unavailable', 'Not included in the plan', { feature });
    }
    return plan;
  }

  /** Call inside a transaction that holds a lock, so parallel requests cannot overshoot. */
  assertWithinLimit(limit: number | null, used: number, name: string, add = 1): void {
    if (!fitsLimit(limit, used, add)) {
      throw new AppError('plan_limit_reached', 'Plan limit reached', { limit, name });
    }
  }
}

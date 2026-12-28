import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { PlanFeatures, PlanKey, PlanLimits } from '@wp/config/plans';
import {
  activeSubscription,
  effectiveWeddingPlan,
  fitsLimit,
  withinUnlinkGrace,
  type EffectivePlan,
  type SubscriptionFacts,
} from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import { fromDbDate, isActiveWedding, isArchived, type LocalDate } from '@wp/core/time';
import type { Db, DbClient, StudioSubscription } from '@wp/db';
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
  async get(key: PlanKey, client: DbClient = this.db): Promise<PlanData> {
    // A cached feature or limit may predate the transaction authorizing this operation.
    if (client !== this.db) {
      const row = await client.plan.findUniqueOrThrow({ where: { key } });
      return {
        key,
        limits: row.limits as unknown as PlanLimits,
        features: row.features as unknown as PlanFeatures,
      };
    }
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
            dateAtUnlink: true,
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
      unlinkDates: wedding.studioLinks.flatMap((l) =>
        l.fullAccessAtUnlink && l.dateAtUnlink ? [fromDbDate(l.dateAtUnlink)] : [],
      ),
    });
    const data = await this.get(effective.key, client);
    return { ...data, ...effective };
  }

  /** The plan of the studio's active subscription, or null when it has none. */
  async forStudio(studioId: string, client: DbClient = this.db): Promise<PlanData | null> {
    const subscriptions = await client.studioSubscription.findMany({ where: { studioId } });
    const active = activeSubscription(facts(subscriptions), new Date());
    return active ? this.get(active.planKey, client) : null;
  }

  /**
   * The weddings holding a place in the studio's plan: the linked active ones, oldest link
   * first, and the unlinked ones whose couple still has the Full plan the studio provided.
   * Without the latter, linking and unlinking would hand out Full plans without limit.
   */
  private async studioPlaces(studioId: string, client: DbClient) {
    const now = new Date();
    const links = await client.weddingStudioLink.findMany({
      where: { studioId, OR: [{ unlinkedAt: null }, { fullAccessAtUnlink: true }] },
      orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
      select: {
        weddingId: true,
        unlinkedAt: true,
        dateAtUnlink: true,
        wedding: {
          select: {
            date: true,
            timezone: true,
            payments: { where: { status: 'paid', planKey: 'couple_full' }, select: { id: true } },
          },
        },
      },
    });
    const linked: string[] = [];
    const current = new Set<string>();
    const grace = new Set<string>();
    for (const { weddingId, unlinkedAt, dateAtUnlink, wedding } of links) {
      const date = fromDbDate(wedding.date);
      if (unlinkedAt === null) {
        current.add(weddingId);
        if (isActiveWedding(date, wedding.timezone, now)) linked.push(weddingId);
      } else if (
        wedding.payments.length === 0 &&
        dateAtUnlink &&
        withinUnlinkGrace(date, fromDbDate(dateAtUnlink), wedding.timezone, now)
      ) {
        grace.add(weddingId);
      }
    }
    return { linked, grace: [...grace].filter((id) => !current.has(id)) };
  }

  /** Places taken, for quota checks; call under the studio's lock. */
  async studioUsage(
    studioId: string,
    client: DbClient = this.db,
    excludeWeddingId?: string,
  ): Promise<{ total: number; grace: number }> {
    const { linked, grace } = await this.studioPlaces(studioId, client);
    const others = (ids: string[]) => ids.filter((id) => id !== excludeWeddingId).length;
    return { total: others(linked) + others(grace), grace: others(grace) };
  }

  /** After a downgrade the weddings linked last are read-only for the studio, not the couple. */
  async studioOverLimit(studioId: string, client: DbClient = this.db): Promise<Set<string>> {
    const limit = (await this.forStudio(studioId, client))?.limits.maxActiveWeddings ?? null;
    if (limit === null) return new Set();
    const { linked, grace } = await this.studioPlaces(studioId, client);
    return new Set(linked.slice(Math.max(0, limit - grace.length)));
  }

  /** Whether a downgrade left this member above the team size; the newest go first. */
  async memberOverLimit(
    studioId: string,
    userId: string,
    client: DbClient = this.db,
  ): Promise<boolean> {
    const limit = (await this.forStudio(studioId, client))?.limits.teamSize ?? null;
    if (limit === null) return false;
    const members = await client.studioMember.findMany({
      where: { studioId },
      select: { userId: true, role: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // The owner always works and takes the first seat.
    const others = members.filter((m) => m.role !== 'owner').map((m) => m.userId);
    const index = others.indexOf(userId);
    return index >= 0 && index + 1 >= limit;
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

    const { limits } = await this.get('couple_free');
    for (const userId of userIds) {
      const others = await tx.wedding.findMany({
        where: { members: { some: { userId, role: 'couple' } }, id: { not: weddingId } },
        select: { date: true, timezone: true },
      });
      const active = others.filter((w) => isActiveWedding(fromDbDate(w.date), w.timezone, now));
      this.assertWithinLimit(limits.maxActiveWeddings, active.length, 'weddings');
    }
    // A lapsed studio must not stop the couple from fixing their own date.
    const studioPlan = studioId ? await this.forStudio(studioId, tx) : null;
    if (studioId && studioPlan) {
      const { total } = await this.studioUsage(studioId, tx, weddingId);
      this.assertWithinLimit(studioPlan.limits.maxActiveWeddings, total, 'weddings');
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

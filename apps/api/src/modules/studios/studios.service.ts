import { Inject, Injectable } from '@nestjs/common';
import type { createStudioSchema, StudioDto, updateStudioSchema } from '@wp/core/contracts/studio';
import { AppError } from '@wp/core/errors';
import type { Db, Studio, User } from '@wp/db';
import type { z } from 'zod';
import type { StudioContext } from '../../access/types.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { orphanFiles } from '../../infra/stored-files.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { requireSales } from '../../providers/payments/payments.js';

@Injectable()
export class StudiosService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly activity: ActivityLog,
    private readonly plans: Plans,
  ) {}

  async create(user: User, input: z.output<typeof createStudioSchema>): Promise<StudioDto> {
    requireSales(this.config.payments.driver);
    const studio = await this.db.$transaction(async (tx) => {
      const created = await tx.studio.create({
        data: {
          ...input,
          locale: user.locale,
          contactEmail: user.email,
          members: { create: { userId: user.id, role: 'owner' } },
        },
      });
      await this.activity.record(
        {
          studioId: created.id,
          actor: { type: 'user', userId: user.id, label: user.name },
          action: 'studio.created',
          entityType: 'studio',
          entityId: created.id,
        },
        tx,
      );
      return created;
    });
    return this.describe(studio, { role: 'owner', subscriptionActive: false, overLimit: false });
  }

  async get(context: StudioContext): Promise<StudioDto> {
    const studio = await this.db.studio.findUniqueOrThrow({ where: { id: context.studioId } });
    return this.describe(studio, context);
  }

  async update(
    context: StudioContext,
    user: User,
    input: z.output<typeof updateStudioSchema>,
  ): Promise<StudioDto> {
    const studio = await this.db.$transaction(async (tx) => {
      const updated = await tx.studio.update({ where: { id: context.studioId }, data: input });
      await this.activity.record(
        {
          studioId: updated.id,
          actor: { type: 'user', userId: user.id, label: user.name },
          action: 'studio.updated',
          entityType: 'studio',
          entityId: updated.id,
          meta: { fields: Object.keys(input) },
        },
        tx,
      );
      return updated;
    });
    return this.describe(studio, context);
  }

  private async describe(
    studio: Studio,
    { role, subscriptionActive, overLimit }: Omit<StudioContext, 'studioId'>,
  ): Promise<StudioDto> {
    const [plan, members, usage] = await Promise.all([
      this.plans.forStudio(studio.id),
      this.db.studioMember.count({ where: { studioId: studio.id } }),
      this.plans.studioUsage(studio.id),
    ]);
    return {
      id: studio.id,
      name: studio.name,
      isVenue: studio.isVenue,
      subdomain: studio.subdomain,
      role,
      subscriptionActive,
      readOnly: overLimit,
      locale: studio.locale,
      contactEmail: studio.contactEmail,
      contactPhone: studio.contactPhone,
      website: studio.website,
      plan: plan && {
        key: plan.key as NonNullable<StudioDto['plan']>['key'],
        maxActiveWeddings: plan.limits.maxActiveWeddings,
        teamSize: plan.limits.teamSize,
        hallTemplates: plan.features.hallTemplates,
        studioBranding: plan.features.studioBranding,
        hidePoweredBy: plan.features.hidePoweredBy,
      },
      usage: { activeWeddings: usage.total, graceWeddings: usage.grace, members },
    };
  }

  /**
   * The only way to delete a studio; the route that calls it must check ownership. Couple
   * weddings are unlinked with their grace recorded. A wedding without a couple would be left
   * to nobody, so it blocks the deletion until it is deleted or a couple joins it.
   */
  async delete(studioId: string, userId: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      // Wedding creation takes the same lock, so no wedding can appear meanwhile.
      await tx.$queryRaw`SELECT 1 FROM "Studio" WHERE "id" = ${studioId} FOR UPDATE`;
      const billing = await tx.studioSubscription.count({
        where: { studioId, status: { in: ['trialing', 'active', 'past_due', 'unpaid', 'paused'] } },
      });
      if (billing > 0) {
        throw new AppError('conflict', 'Cancel the subscription first', { reason: 'subscription' });
      }
      const orphans = await tx.wedding.findMany({
        where: {
          studioLinks: { some: { studioId, unlinkedAt: null } },
          members: { none: { role: 'couple' } },
        },
        select: { id: true },
      });
      if (orphans.length > 0) {
        throw new AppError('conflict', 'Weddings without a couple are still linked', {
          reason: 'weddings_without_couple',
          weddingIds: orphans.map((w) => w.id),
        });
      }
      const now = new Date();
      await this.plans.recordStudioCover(now, studioId, tx);
      const active = { studioId, unlinkedAt: null };
      const ended = { unlinkedAt: now, unlinkedByUserId: userId };
      const links = await tx.weddingStudioLink.findMany({
        where: active,
        select: { id: true, fullProvidedAt: true, wedding: { select: { date: true } } },
      });
      for (const link of links) {
        await tx.weddingStudioLink.update({
          where: { id: link.id },
          data: {
            ...ended,
            dateAtUnlink: link.wedding.date,
            fullAccessAtUnlink: link.fullProvidedAt !== null,
          },
        });
      }
      await tx.deletionRequest.create({
        data: {
          kind: 'studio',
          studioId,
          requestedByUserId: userId,
          executeAt: now,
          executedAt: now,
        },
      });
      await orphanFiles(tx, { studioId });
      await tx.studio.delete({ where: { id: studioId } });
    });
  }
}

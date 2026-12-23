import { Inject, Injectable } from '@nestjs/common';
import type { createStudioSchema, StudioDto } from '@wp/core/contracts/studio';
import { AppError } from '@wp/core/errors';
import type { Db, User } from '@wp/db';
import type { z } from 'zod';
import type { StudioContext } from '../../access/types.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';

@Injectable()
export class StudiosService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
    private readonly plans: Plans,
  ) {}

  async create(user: User, input: z.output<typeof createStudioSchema>): Promise<StudioDto> {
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
    return {
      id: studio.id,
      name: studio.name,
      isVenue: studio.isVenue,
      subdomain: studio.subdomain,
      role: 'owner',
      subscriptionActive: false,
    };
  }

  async get(context: StudioContext): Promise<StudioDto> {
    const studio = await this.db.studio.findUniqueOrThrow({ where: { id: context.studioId } });
    return {
      id: studio.id,
      name: studio.name,
      isVenue: studio.isVenue,
      subdomain: studio.subdomain,
      role: context.role,
      subscriptionActive: context.subscriptionActive,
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
      await tx.weddingStudioLink.updateMany({
        where: { ...active, fullProvidedAt: { not: null } },
        data: { ...ended, fullAccessAtUnlink: true },
      });
      await tx.weddingStudioLink.updateMany({ where: active, data: ended });
      await tx.deletionRequest.create({
        data: {
          kind: 'studio',
          studioId,
          requestedByUserId: userId,
          executeAt: now,
          executedAt: now,
        },
      });
      await tx.studio.delete({ where: { id: studioId } });
    });
  }
}

import { Inject, Injectable } from '@nestjs/common';
import type {
  createWeddingSchema,
  WeddingDto,
  WeddingSummaryDto,
} from '@wp/core/contracts/wedding';
import { accessMap } from '@wp/core/policy';
import { randomPublicId } from '@wp/core/tokens';
import { fromDbDate, isActiveWedding, isArchived, toDbDate } from '@wp/core/time';
import type { Db, Prisma, User, Wedding } from '@wp/db';
import type { z } from 'zod';
import type { StudioContext, WeddingContext } from '../../access/types.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';

type CreateInput = z.output<typeof createWeddingSchema>;

const toSummary = (wedding: Wedding, role: WeddingSummaryDto['role']): WeddingSummaryDto => ({
  id: wedding.id,
  publicId: wedding.publicId,
  partner1Name: wedding.partner1Name,
  partner2Name: wedding.partner2Name,
  date: fromDbDate(wedding.date),
  city: wedding.city,
  timezone: wedding.timezone,
  currency: wedding.currency,
  locales: wedding.locales,
  defaultLocale: wedding.defaultLocale,
  rsvpDeadline: wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline),
  archived: isArchived(fromDbDate(wedding.date), wedding.timezone, new Date()),
  role,
});

const newWedding = (input: CreateInput, userId: string): Prisma.WeddingUncheckedCreateInput => ({
  ...input,
  date: toDbDate(input.date),
  publicId: randomPublicId(),
  finderSlug: randomPublicId(),
  createdByUserId: userId,
});

const countActive = (weddings: { date: Date; timezone: string }[]) =>
  weddings.filter((w) => isActiveWedding(fromDbDate(w.date), w.timezone, new Date())).length;

@Injectable()
export class WeddingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
  ) {}

  async createForCouple(user: User, input: CreateInput): Promise<WeddingSummaryDto> {
    const { limits } = await this.plans.get('couple_free');
    const wedding = await this.db.$transaction(async (tx) => {
      // The row lock serializes parallel requests of one user around the quota.
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
      const own = await tx.wedding.findMany({
        where: { members: { some: { userId: user.id, role: 'couple' } } },
        select: { date: true, timezone: true },
      });
      this.plans.assertWithinLimit(limits.maxActiveWeddings, countActive(own), 'weddings');
      const created = await tx.wedding.create({
        data: {
          ...newWedding(input, user.id),
          members: { create: { userId: user.id, role: 'couple' } },
        },
      });
      await this.activity.record(
        {
          weddingId: created.id,
          actor: { type: 'user', userId: user.id, label: user.name },
          action: 'wedding.created',
          entityType: 'wedding',
          entityId: created.id,
        },
        tx,
      );
      return created;
    });
    return toSummary(wedding, 'couple');
  }

  async createForStudio(
    studio: StudioContext,
    user: User,
    input: CreateInput,
  ): Promise<WeddingSummaryDto> {
    const plan = await this.plans.forStudio(studio.studioId);
    const wedding = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Studio" WHERE "id" = ${studio.studioId} FOR UPDATE`;
      const linked = await tx.wedding.findMany({
        where: { studioLinks: { some: { studioId: studio.studioId, unlinkedAt: null } } },
        select: { date: true, timezone: true },
      });
      this.plans.assertWithinLimit(
        plan ? plan.limits.maxActiveWeddings : 0,
        countActive(linked),
        'weddings',
      );
      const created = await tx.wedding.create({
        data: {
          ...newWedding(input, user.id),
          studioLinks: { create: { studioId: studio.studioId, linkedByUserId: user.id } },
        },
      });
      await this.activity.record(
        {
          weddingId: created.id,
          studioId: studio.studioId,
          actor: { type: 'user', userId: user.id, label: user.name },
          action: 'wedding.created',
          entityType: 'wedding',
          entityId: created.id,
        },
        tx,
      );
      return created;
    });
    return toSummary(wedding, 'studio');
  }

  async list(userId: string): Promise<WeddingSummaryDto[]> {
    const weddings = await this.db.wedding.findMany({
      where: {
        OR: [
          { members: { some: { userId } } },
          {
            studioLinks: { some: { unlinkedAt: null, studio: { members: { some: { userId } } } } },
          },
        ],
      },
      include: { members: { where: { userId } } },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    });
    return weddings.map(({ members, ...wedding }) =>
      toSummary(wedding, members[0]?.role ?? 'studio'),
    );
  }

  async get({ wedding, facts }: WeddingContext): Promise<WeddingDto> {
    const plan = await this.plans.forWedding(wedding.id);
    return {
      ...toSummary(wedding, facts.membership?.role ?? 'studio'),
      plan: { key: plan.key, source: plan.source },
      access: accessMap(facts),
    };
  }
}

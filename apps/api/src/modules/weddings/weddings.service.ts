import { Inject, Injectable } from '@nestjs/common';
import type {
  createWeddingSchema,
  OverviewDto,
  rescheduleWeddingSchema,
  updateWeddingSchema,
  WeddingDto,
  WeddingSettingsDto,
  WeddingSummaryDto,
} from '@wp/core/contracts/wedding';
import { AppError } from '@wp/core/errors';
import { accessMap, can } from '@wp/core/policy';
import { randomPublicId } from '@wp/core/tokens';
import {
  fromDbDate,
  isActiveWedding,
  isArchived,
  isDeadlinePassed,
  toDbDate,
  todayIn,
} from '@wp/core/time';
import type { Db, Prisma, User, Wedding } from '@wp/db';
import type { z } from 'zod';
import type { SessionContext, StudioContext, WeddingContext } from '../../access/types.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import { newEventData } from '../events/event-data.js';
import { userActor } from '../guests/actor.js';
import { lockWedding } from '../guests/locks.js';
import { buildOverview } from './overview.js';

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

const newWedding = (
  { events, ...input }: CreateInput,
  userId: string,
): Prisma.WeddingUncheckedCreateInput => ({
  ...input,
  date: toDbDate(input.date),
  publicId: randomPublicId(),
  finderSlug: randomPublicId(),
  createdByUserId: userId,
  events: { create: events.map((event, index) => newEventData(event, input.date, index)) },
});

const toSettings = (wedding: Wedding): WeddingSettingsDto => ({
  partner1Name: wedding.partner1Name,
  partner2Name: wedding.partner2Name,
  date: fromDbDate(wedding.date),
  city: wedding.city,
  timezone: wedding.timezone,
  currency: wedding.currency,
  locales: wedding.locales,
  defaultLocale: wedding.defaultLocale,
  rsvpDeadline: wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline),
  finderEnabled: wedding.finderEnabled,
  finderDaysBefore: wedding.finderDaysBefore,
  finderDaysAfter: wedding.finderDaysAfter,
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

  settings({ wedding }: WeddingContext): WeddingSettingsDto {
    return toSettings(wedding);
  }

  async reschedule(
    context: WeddingContext,
    session: SessionContext,
    input: z.output<typeof rescheduleWeddingSchema>,
  ): Promise<WeddingSettingsDto> {
    return this.update(context, session, input);
  }

  async update(
    { wedding }: WeddingContext,
    session: SessionContext,
    input: z.output<typeof updateWeddingSchema>,
  ): Promise<WeddingSettingsDto> {
    const { date, rsvpDeadline, ...fields } = input;
    const updated = await this.db.$transaction(async (tx) => {
      await lockWedding(tx, wedding.id);
      const current = await tx.wedding.findUniqueOrThrow({ where: { id: wedding.id } });
      const locales = fields.locales ?? current.locales;
      if (!locales.includes(fields.defaultLocale ?? current.defaultLocale)) {
        throw new AppError('validation_failed', 'Request validation failed', [
          { path: 'defaultLocale', message: 'default_locale_not_enabled' },
        ]);
      }
      const before = current.rsvpDeadline && fromDbDate(current.rsvpDeadline);
      const deadline =
        rsvpDeadline === undefined || rsvpDeadline === before
          ? {}
          : {
              rsvpDeadline: rsvpDeadline && toDbDate(rsvpDeadline),
              // Reminder thresholds already behind this moment are skipped.
              rsvpDeadlineSetAt: rsvpDeadline && new Date(),
            };
      await this.changeDate(tx, current, date, fields.timezone);
      await this.activity.record(
        {
          weddingId: wedding.id,
          actor: userActor(session),
          action: 'wedding.updated',
          entityType: 'wedding',
          entityId: wedding.id,
          meta: { fields: Object.keys(input) },
        },
        tx,
      );
      return tx.wedding.update({
        where: { id: wedding.id },
        data: { ...fields, ...deadline, date: date && toDbDate(date) },
      });
    });
    return toSettings(updated);
  }

  /** Call before the date or the timezone is written. */
  private async changeDate(
    tx: Prisma.TransactionClient,
    current: Wedding,
    date: string | undefined,
    timezone: string | undefined,
  ): Promise<void> {
    const before = fromDbDate(current.date);
    const next = date ?? before;
    if (next === before && (timezone ?? current.timezone) === current.timezone) return;
    await this.plans.assertReschedule(tx, current.id, { date: next, timezone });
    // Events of the wedding day move with it; those set on other days keep their dates.
    await tx.event.updateMany({
      where: { weddingId: current.id, date: current.date },
      data: { date: toDbDate(next) },
    });
  }

  overview({ wedding, facts }: WeddingContext): Promise<OverviewDto> {
    const now = new Date();
    const deadline = wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline);
    const today = todayIn(wedding.timezone, now);
    return buildOverview(this.db, wedding.id, {
      daysLeft: Math.round((wedding.date.getTime() - toDbDate(today).getTime()) / 86_400_000),
      rsvpDeadline: deadline,
      deadlinePassed: isDeadlinePassed(deadline, wedding.timezone, now),
      withGuests: can(facts, 'guests', 'read'),
      withDietary: can(facts, 'dietary', 'read'),
    });
  }
}

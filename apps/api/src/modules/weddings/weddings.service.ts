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
import type { duplicateWeddingSchema } from '@wp/core/contracts/studio';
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
import { WeddingAccessService } from '../../access/wedding-access.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { checkDateAccess } from '../events/date-access.js';
import { newEventData } from '../events/event-data.js';
import { userActor } from '../guests/actor.js';
import { createPlanFrom, elementsOf, findHall } from '../halls/template.js';
import { weddingBrand } from '../studios/brand.js';
import { copyWedding } from './duplicate.js';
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
    private readonly access: WeddingAccessService,
    private readonly activity: ActivityLog,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async createForCouple(user: User, input: CreateInput): Promise<WeddingSummaryDto> {
    const { limits } = await this.plans.get('couple_free');
    const wedding = await transact(this.db, async (tx) => {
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

  createForStudio(
    studio: StudioContext,
    user: User,
    input: CreateInput,
    { hallTemplateId }: { hallTemplateId?: string } = {},
  ): Promise<WeddingSummaryDto> {
    return this.addToStudio(studio, user, async (tx) => {
      const wedding = await tx.wedding.create({
        data: newWedding(input, user.id),
        include: { events: { orderBy: { sortOrder: 'asc' } } },
      });
      if (!hallTemplateId) return wedding;
      await this.plans.assertStudioFeature(studio.studioId, 'hallTemplates', tx);
      const hall = await findHall(tx, studio.studioId, hallTemplateId);
      // The hall is where people sit down: the banquet, or else the first event.
      const event = wedding.events.find((e) => e.kind === 'banquet') ?? wedding.events[0];
      if (!event) {
        throw new AppError('validation_failed', 'Request validation failed', [
          { path: 'events', message: 'event_required_for_hall' },
        ]);
      }
      await createPlanFrom(
        tx,
        { weddingId: wedding.id, eventId: event.id },
        { ...hall, elements: elementsOf(hall) },
      );
      return wedding;
    });
  }

  /** Settings, events, menus, hall plans and design; no people, texts or answers. */
  async duplicateForStudio(
    studio: StudioContext,
    user: User,
    sourceId: string,
    input: z.output<typeof duplicateWeddingSchema>,
  ): Promise<WeddingSummaryDto> {
    const source = await this.db.wedding.findFirst({
      where: {
        id: sourceId,
        studioLinks: { some: { studioId: studio.studioId, unlinkedAt: null } },
      },
    });
    if (!source) throw new AppError('not_found');
    if (isArchived(input.date, source.timezone, new Date())) {
      throw new AppError('validation_failed', 'The date is already archived', [
        { path: 'date', message: 'date_archived' },
      ]);
    }
    return this.addToStudio(studio, user, async (tx) => {
      const { isVenue } = await tx.studio.findUniqueOrThrow({ where: { id: studio.studioId } });
      return copyWedding(tx, source, user.id, input, { keepLocation: isVenue });
    });
  }

  /** The one way a studio gains a new wedding: under the studio's lock and its plan limit. */
  private async addToStudio(
    studio: StudioContext,
    user: User,
    create: (tx: Tx) => Promise<Wedding>,
  ): Promise<WeddingSummaryDto> {
    const { studioId } = studio;
    const plan = await this.plans.forStudio(studioId);
    const wedding = await transact(this.db, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Studio" WHERE "id" = ${studioId} FOR UPDATE`;
      const { total } = await this.plans.studioUsage(studioId, tx);
      this.plans.assertWithinLimit(plan ? plan.limits.maxActiveWeddings : 0, total, 'weddings');
      const created = await create(tx);
      await tx.weddingStudioLink.create({
        data: {
          weddingId: created.id,
          studioId,
          linkedByUserId: user.id,
          fullProvidedAt: studio.subscriptionActive ? new Date() : null,
        },
      });
      await this.activity.record(
        {
          weddingId: created.id,
          studioId,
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
    const [plan, link, brand] = await Promise.all([
      this.plans.forWedding(wedding.id),
      this.db.weddingStudioLink.findFirst({
        where: { weddingId: wedding.id, unlinkedAt: null },
        select: { studio: { select: { id: true, name: true } } },
      }),
      weddingBrand({ db: this.db, plans: this.plans, config: this.config }, wedding.id),
    ]);
    return {
      ...toSummary(wedding, facts.membership?.role ?? 'studio'),
      plan: { key: plan.key, source: plan.source },
      access: accessMap(facts),
      studio: link?.studio ?? null,
      brand,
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
    return this.update(context, session, input, 'reschedule');
  }

  async update(
    context: WeddingContext,
    session: SessionContext,
    input: z.output<typeof updateWeddingSchema>,
    action: 'write' | 'reschedule' = 'write',
  ): Promise<WeddingSettingsDto> {
    const { wedding } = context;
    const { date, rsvpDeadline, ...fields } = input;
    const updated = await transact(this.db, async (tx) => {
      await lockWedding(tx, wedding.id);
      const current =
        date || fields.timezone
          ? await checkDateAccess(tx, this.access, { context, session }, action)
          : await tx.wedding.findUniqueOrThrow({ where: { id: wedding.id } });
      const locales = fields.locales ?? current.locales;
      if (!locales.includes(fields.defaultLocale ?? current.defaultLocale)) {
        throw new AppError('validation_failed', 'Request validation failed', [
          { path: 'defaultLocale', message: 'default_locale_not_enabled' },
        ]);
      }
      if (fields.currency && fields.currency !== current.currency) {
        await this.assertNoAmounts(tx, wedding.id);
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

  /** Amounts are stored without a currency: changing it would silently revalue them. */
  private async assertNoAmounts(tx: Tx, weddingId: string): Promise<void> {
    const found = await Promise.all([
      tx.budgetItem.count({
        where: { weddingId, OR: [{ plannedMinor: { not: 0 } }, { actualMinor: { not: 0 } }] },
      }),
      tx.vendor.count({ where: { weddingId, totalMinor: { not: 0 } } }),
      tx.vendorPayment.count({ where: { weddingId } }),
    ]);
    if (found.some((count) => count > 0)) {
      throw new AppError('currency_locked', 'The budget already has amounts');
    }
  }

  /** Call before the date or the timezone is written. */
  private async changeDate(
    tx: Tx,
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

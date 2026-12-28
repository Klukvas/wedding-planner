import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type {
  createEventSchema,
  EventDto,
  MenuOptionDto,
  menuOptionInputSchema,
  updateEventSchema,
  updateMenuOptionSchema,
} from '@wp/core/contracts/events';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { fromDbDate, toDbDate } from '@wp/core/time';
import type { Db, Prisma } from '@wp/db';
import type { z } from 'zod';
import { WeddingAccessService } from '../../access/wedding-access.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { DB } from '../../infra/tokens.js';
import {
  lockEvent,
  lockHouseholds,
  lockPlans,
  lockWedding,
  transact,
  type Tx,
} from '../../infra/transaction.js';
import { userActor } from '../guests/actor.js';
import type { Caller } from '../guests/guests.service.js';
import { checkDateAccess } from './date-access.js';
import { eventFields, json, newEventData, toMenuOption } from './event-data.js';

const MAX_MENU_OPTIONS = 20;

const limitReached = (name: string, limit: number) =>
  new AppError('limit_reached', 'Limit reached', { name, limit });

@Injectable()
export class EventsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
    private readonly access: WeddingAccessService,
  ) {}

  async list(weddingId: string, eventId?: string): Promise<EventDto[]> {
    const ids = { weddingId, ...(eventId ? { id: eventId } : {}) };
    const events = await this.db.event.findMany({
      where: ids,
      orderBy: [{ sortOrder: 'asc' }, { date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
      include: {
        menuOptions: { where: { deletedAt: null }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
      },
    });
    const scope = { eventId: { in: events.map((e) => e.id) } };
    const [invited, answered, seated] = await Promise.all([
      this.db.householdEventInvite.groupBy({
        by: ['eventId'],
        where: { ...scope, household: { deletedAt: null } },
        _count: true,
      }),
      this.db.eventResponse.groupBy({
        by: ['eventId'],
        where: { ...scope, status: { not: 'pending' }, guest: { deletedAt: null } },
        _count: true,
      }),
      this.db.seatAssignment.groupBy({
        by: ['eventId'],
        where: { ...scope, elementId: { not: null } },
        _count: true,
      }),
    ]);
    const count = (groups: { eventId: string; _count: number }[], id: string) =>
      groups.find((g) => g.eventId === id)?._count ?? 0;
    return events.map((event) => ({
      ...eventFields(event),
      sortOrder: event.sortOrder,
      menu: event.menuOptions.map(toMenuOption),
      invitedHouseholds: count(invited, event.id),
      answeredGuests: count(answered, event.id),
      seatedGuests: count(seated, event.id),
    }));
  }

  private async one(weddingId: string, eventId: string): Promise<EventDto> {
    const [event] = await this.list(weddingId, eventId);
    if (!event) throw new AppError('not_found');
    return event;
  }

  private async find(tx: Tx, weddingId: string, eventId: string) {
    const event = await tx.event.findFirst({ where: { id: eventId, weddingId } });
    if (!event) throw new AppError('not_found');
    return event;
  }

  async create(caller: Caller, input: z.output<typeof createEventSchema>): Promise<EventDto> {
    const { wedding } = caller.context;
    const { inviteAll, ...fields } = input;
    const id = await transact(this.db, async (tx) => {
      await lockWedding(tx, wedding.id);
      const current = await checkDateAccess(tx, this.access, caller, 'write');
      const existing = await tx.event.findMany({
        where: { weddingId: wedding.id },
        select: { sortOrder: true },
      });
      if (existing.length >= LIMITS.maxEventsPerWedding) {
        throw limitReached('events', LIMITS.maxEventsPerWedding);
      }
      const sortOrder = Math.max(-1, ...existing.map((e) => e.sortOrder)) + 1;
      const event = await tx.event.create({
        data: {
          ...newEventData(fields, fromDbDate(current.date), sortOrder),
          weddingId: wedding.id,
        },
      });
      if (inviteAll) {
        const households = await tx.household.findMany({
          where: { weddingId: wedding.id, deletedAt: null },
          select: { id: true },
        });
        await lockHouseholds(
          tx,
          households.map((h) => h.id),
        );
        await tx.householdEventInvite.createMany({
          data: households.map((h) => ({ householdId: h.id, eventId: event.id })),
        });
        await tx.household.updateMany({
          where: { id: { in: households.map((h) => h.id) } },
          data: { version: { increment: 1 } },
        });
      }
      await this.record(tx, caller, 'event.created', event.id);
      return event.id;
    });
    return this.one(wedding.id, id);
  }

  async update(
    caller: Caller,
    eventId: string,
    input: z.output<typeof updateEventSchema>,
  ): Promise<EventDto> {
    const weddingId = caller.context.wedding.id;
    const { date, title, dressCode, description, ...fields } = input;
    await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      await checkDateAccess(tx, this.access, caller, 'write');
      await this.find(tx, weddingId, eventId);
      await tx.event.update({
        where: { id: eventId },
        data: {
          ...fields,
          date: date && toDbDate(date),
          title: json(title),
          dressCode: json(dressCode),
          description: json(description),
        },
      });
      await this.record(tx, caller, 'event.updated', eventId, { fields: Object.keys(input) });
    });
    return this.one(weddingId, eventId);
  }

  async reorder(caller: Caller, eventIds: string[]): Promise<EventDto[]> {
    const weddingId = caller.context.wedding.id;
    await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      const events = await tx.event.findMany({ where: { weddingId }, select: { id: true } });
      const wanted = new Set(eventIds);
      if (
        wanted.size !== eventIds.length ||
        wanted.size !== events.length ||
        events.some((e) => !wanted.has(e.id))
      ) {
        throw new AppError('conflict');
      }
      for (const [sortOrder, id] of eventIds.entries()) {
        await tx.event.update({ where: { id }, data: { sortOrder } });
      }
      await this.record(tx, caller, 'event.reordered', undefined);
    });
    return this.list(weddingId);
  }

  async remove(caller: Caller, eventId: string, confirm: boolean): Promise<void> {
    const { wedding, facts } = caller.context;
    await transact(this.db, async (tx) => {
      await lockWedding(tx, wedding.id);
      await this.find(tx, wedding.id, eventId);
      // Deleted households too: a restore must not meet a half-removed event.
      const households = await tx.household.findMany({
        where: { weddingId: wedding.id },
        select: { id: true },
      });
      await lockHouseholds(
        tx,
        households.map((h) => h.id),
      );
      await lockPlans(tx, wedding.id);
      await lockEvent(tx, eventId);
      const impact = {
        answers: await tx.eventResponse.count({
          where: { eventId, status: { not: 'pending' } },
        }),
        seats: await tx.seatAssignment.count({ where: { eventId, elementId: { not: null } } }),
        households: await tx.householdEventInvite.count({ where: { eventId } }),
        floorPlan: (await tx.floorPlan.count({ where: { eventId } })) > 0,
      };
      // Losing answers is destroying guest records, not editing a setting.
      const losesAnswers = impact.answers > 0 || impact.seats > 0;
      if (losesAnswers && !can(facts, 'guests', 'delete')) throw new AppError('forbidden');
      if ((losesAnswers || impact.floorPlan) && !confirm) {
        throw new AppError('confirmation_required', 'Data would be lost', impact);
      }
      // A guest page that still shows the event must reload before it writes.
      await tx.household.updateMany({
        where: {
          weddingId: wedding.id,
          OR: [
            { eventInvites: { some: { eventId } } },
            { guests: { some: { responses: { some: { eventId } } } } },
          ],
        },
        data: { version: { increment: 1 } },
      });
      await tx.dayContact.updateMany({
        where: { weddingId: wedding.id, eventId },
        data: { eventId: null, version: { increment: 1 } },
      });
      await tx.event.delete({ where: { id: eventId } });
      await this.record(tx, caller, 'event.deleted', eventId, impact);
    });
  }

  async addOption(
    caller: Caller,
    eventId: string,
    input: z.output<typeof menuOptionInputSchema>,
  ): Promise<MenuOptionDto> {
    const weddingId = caller.context.wedding.id;
    const option = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      await this.find(tx, weddingId, eventId);
      const existing = await tx.menuOption.findMany({
        where: { eventId, deletedAt: null },
        select: { sortOrder: true },
      });
      if (existing.length >= MAX_MENU_OPTIONS) throw limitReached('menu', MAX_MENU_OPTIONS);
      const { description, sortOrder, ...fields } = input;
      const created = await tx.menuOption.create({
        data: {
          ...fields,
          description: json(description),
          sortOrder: sortOrder ?? Math.max(-1, ...existing.map((o) => o.sortOrder)) + 1,
          weddingId,
          eventId,
        },
      });
      await this.record(tx, caller, 'menu.created', created.id);
      return created;
    });
    return toMenuOption(option);
  }

  private async findOption(tx: Tx, weddingId: string, eventId: string, optionId: string) {
    const option = await tx.menuOption.findFirst({
      where: { id: optionId, eventId, weddingId, deletedAt: null },
    });
    if (!option) throw new AppError('not_found');
    return option;
  }

  async updateOption(
    caller: Caller,
    eventId: string,
    optionId: string,
    input: z.output<typeof updateMenuOptionSchema>,
  ): Promise<MenuOptionDto> {
    const weddingId = caller.context.wedding.id;
    const { description, ...fields } = input;
    const option = await transact(this.db, async (tx) => {
      await this.findOption(tx, weddingId, eventId, optionId);
      await this.record(tx, caller, 'menu.updated', optionId);
      return tx.menuOption.update({
        where: { id: optionId },
        data: { ...fields, description: json(description) },
      });
    });
    return toMenuOption(option);
  }

  async removeOption(
    caller: Caller,
    eventId: string,
    optionId: string,
    confirm: boolean,
  ): Promise<void> {
    const weddingId = caller.context.wedding.id;
    await transact(this.db, async (tx) => {
      await this.findOption(tx, weddingId, eventId, optionId);
      const answers = await tx.eventResponse.count({
        where: { menuOptionId: optionId, status: 'attending', guest: { deletedAt: null } },
      });
      if (answers > 0 && !confirm) {
        throw new AppError('confirmation_required', 'Guests chose this dish', { answers });
      }
      await tx.menuOption.update({ where: { id: optionId }, data: { deletedAt: new Date() } });
      await this.record(tx, caller, 'menu.deleted', optionId);
    });
  }

  private record(
    tx: Tx,
    { context, session }: Caller,
    action: string,
    entityId: string | undefined,
    meta?: Prisma.InputJsonValue,
  ): Promise<void> {
    return this.activity.record(
      {
        weddingId: context.wedding.id,
        actor: userActor(session),
        action,
        entityType: action.startsWith('menu.') ? 'menuOption' : 'event',
        entityId,
        meta,
      },
      tx,
    );
  }
}

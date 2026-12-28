import { Inject, Injectable } from '@nestjs/common';
import type {
  createTimelineItemSchema,
  reorderTimelineSchema,
  shiftTimelineSchema,
  TimelineDto,
  updateTimelineItemSchema,
} from '@wp/core/contracts/timeline';
import type { LocalizedText } from '@wp/core/contracts/events';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { fromDbDate } from '@wp/core/time';
import {
  minuteOf,
  overlaps,
  reorder,
  sameResponsible,
  shiftFrom,
  sortSchedule,
  type TimeChange,
} from '@wp/core/timeline';
import type { Db, TimelineItem } from '@wp/db';
import type { z } from 'zod';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { WeddingAccessService } from '../../access/wedding-access.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import { transact, type Tx } from '../../infra/transaction.js';
import { userActor } from '../guests/actor.js';
import { visibleContacts } from './contact-view.js';
import { snapshot, timelineAccess } from './timeline-access.js';
import { entry, EVENT_ORDER, zoneOf } from './view.js';

export const MAX_ITEMS_PER_EVENT = 200;

export interface Caller {
  context: WeddingContext;
  session: SessionContext;
}

const outOfRange = (path: string) =>
  new AppError('validation_failed', 'The time would leave the plan', [
    { path, message: 'out_of_range' },
  ]);

@Injectable()
export class TimelineService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
    private readonly access: WeddingAccessService,
  ) {}

  async get(caller: Caller): Promise<TimelineDto> {
    return this.db.$transaction(async (tx) => {
      const { wedding, facts } = await timelineAccess(tx, this.access, caller, 'read');
      const [events, items, contacts, plan] = await Promise.all([
        tx.event.findMany({ where: { weddingId: wedding.id }, orderBy: [...EVENT_ORDER] }),
        tx.timelineItem.findMany({ where: { weddingId: wedding.id } }),
        tx.dayContact.findMany({
          where: {
            ...visibleContacts(wedding.id),
            responsibleFor: { some: { weddingId: wedding.id } },
          },
          select: { id: true, name: true },
        }),
        this.plans.forWedding(wedding.id, tx),
      ]);
      const byId = new Map(contacts.map((contact) => [contact.id, contact]));
      for (const item of items) {
        if (item.responsibleContactId && !byId.has(item.responsibleContactId)) {
          item.responsibleContactId = null;
        }
      }
      return {
        events: events.map((event) => {
          const own = sortSchedule(items.filter((i) => i.eventId === event.id));
          return {
            id: event.id,
            kind: event.kind,
            title: event.title as LocalizedText | null,
            date: fromDbDate(event.date),
            zone: zoneOf(event, wedding.timezone),
            items: own.map((item) => ({
              ...entry(item, event, wedding.timezone),
              id: item.id,
              eventId: item.eventId,
              sortOrder: item.sortOrder,
              responsibleContact: item.responsibleContactId
                ? byId.get(item.responsibleContactId)!
                : null,
            })),
            overlaps: overlaps(own).map(([a, b]) => ({
              itemIds: [a.id, b.id] as [string, string],
              sameResponsible: sameResponsible(a, b),
            })),
          };
        }),
        included: plan.features.timeline,
        canWrite: plan.features.timeline && can(facts, 'timeline', 'write'),
      };
    }, snapshot);
  }

  private async change<T>(
    { context, session }: Caller,
    action: string,
    work: (tx: Tx, weddingId: string) => Promise<{ entityId: string; result: T }>,
  ): Promise<T> {
    const weddingId = context.wedding.id;
    return transact(this.db, async (tx) => {
      await timelineAccess(tx, this.access, { context, session }, 'write', this.plans);
      const { entityId, result } = await work(tx, weddingId);
      await this.activity.record(
        {
          weddingId,
          actor: userActor(session),
          action,
          entityType: 'timeline_item',
          entityId,
        },
        tx,
      );
      return result;
    });
  }

  private async checkContact(tx: Tx, weddingId: string, id?: string | null) {
    if (id && !(await tx.dayContact.count({ where: { id, ...visibleContacts(weddingId) } }))) {
      throw new AppError('not_found');
    }
  }

  private async item(tx: Tx, weddingId: string, id: string): Promise<TimelineItem> {
    const item = await tx.timelineItem.findFirst({ where: { id, weddingId } });
    if (!item) throw new AppError('not_found');
    return item;
  }

  private async apply(tx: Tx, changes: readonly TimeChange[]): Promise<void> {
    for (const { id, ...data } of changes) await tx.timelineItem.update({ where: { id }, data });
  }

  create(
    caller: Caller,
    input: z.output<typeof createTimelineItemSchema>,
  ): Promise<{ id: string }> {
    return this.change(caller, 'timeline_item.created', async (tx, weddingId) => {
      const event = await tx.event.count({ where: { id: input.eventId, weddingId } });
      if (!event) throw new AppError('not_found');
      await this.checkContact(tx, weddingId, input.responsibleContactId);
      const existing = await tx.timelineItem.findMany({
        where: { eventId: input.eventId },
        select: { sortOrder: true },
      });
      if (existing.length >= MAX_ITEMS_PER_EVENT) {
        throw new AppError('limit_reached', 'Limit reached', {
          name: 'timelineItems',
          limit: MAX_ITEMS_PER_EVENT,
        });
      }
      const sortOrder = Math.max(-1, ...existing.map((i) => i.sortOrder)) + 1;
      const { id } = await tx.timelineItem.create({ data: { ...input, weddingId, sortOrder } });
      return { entityId: id, result: { id } };
    });
  }

  update(
    caller: Caller,
    id: string,
    { shiftFollowing, ...input }: z.output<typeof updateTimelineItemSchema>,
  ): Promise<void> {
    return this.change(caller, 'timeline_item.updated', async (tx, weddingId) => {
      const current = await this.item(tx, weddingId, id);
      await this.checkContact(tx, weddingId, input.responsibleContactId);
      if (shiftFollowing) {
        const delta =
          minuteOf({
            startTime: input.startTime ?? current.startTime,
            dayOffset: input.dayOffset ?? current.dayOffset,
          }) - minuteOf(current);
        if (delta !== 0) {
          const items = await tx.timelineItem.findMany({ where: { eventId: current.eventId } });
          const changes = shiftFrom(items, id, delta);
          if (!changes) throw outOfRange('startTime');
          await this.apply(tx, changes);
        }
      }
      await tx.timelineItem.update({ where: { id }, data: input });
      return { entityId: id, result: undefined };
    });
  }

  remove(caller: Caller, id: string): Promise<void> {
    return this.change(caller, 'timeline_item.deleted', async (tx, weddingId) => {
      await this.item(tx, weddingId, id);
      await tx.timelineItem.delete({ where: { id } });
      return { entityId: id, result: undefined };
    });
  }

  shift(caller: Caller, { itemId, minutes }: z.output<typeof shiftTimelineSchema>): Promise<void> {
    return this.change(caller, 'timeline_item.shifted', async (tx, weddingId) => {
      const current = await this.item(tx, weddingId, itemId);
      const items = await tx.timelineItem.findMany({ where: { eventId: current.eventId } });
      const changes = shiftFrom(items, itemId, minutes);
      if (!changes) throw outOfRange('minutes');
      await this.apply(tx, changes);
      return { entityId: itemId, result: undefined };
    });
  }

  reorder(
    caller: Caller,
    { eventId, itemIds }: z.output<typeof reorderTimelineSchema>,
  ): Promise<void> {
    return this.change(caller, 'timeline_item.reordered', async (tx, weddingId) => {
      const items = await tx.timelineItem.findMany({ where: { weddingId, eventId } });
      if (items.length === 0) throw new AppError('not_found');
      const changes = reorder(items, itemIds);
      // The list the caller saw is no longer the list there is.
      if (!changes) throw new AppError('conflict', 'The plan has changed', { reason: 'items' });
      await this.apply(tx, changes);
      return { entityId: eventId, result: undefined };
    });
  }
}

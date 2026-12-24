import { Inject, Injectable } from '@nestjs/common';
import type { LocalizedText } from '@wp/core/contracts/events';
import type {
  HistoryEntryDto,
  HouseholdHistoryDto,
  householdHistoryQuerySchema,
} from '@wp/core/contracts/history';
import type { ResponseChange } from '@wp/core/contracts/rsvp';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import type { Db } from '@wp/db';
import type { z } from 'zod';
import { DB } from '../../infra/tokens.js';
import type { Caller } from './guests.service.js';

/**
 * One household's answers, sends and links in one list. A household has few enough of them to
 * merge here; deleted households keep their history.
 */
@Injectable()
export class HistoryService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async page(
    { context }: Caller,
    householdId: string,
    query: z.output<typeof householdHistoryQuerySchema>,
  ): Promise<HouseholdHistoryDto> {
    const weddingId = context.wedding.id;
    const household = await this.db.household.findFirst({
      where: { id: householdId, weddingId },
      include: { inviteTokens: true },
    });
    if (!household) throw new AppError('not_found');
    const dietary = can(context.facts, 'dietary', 'read');
    // Sends and links belong to the invitation section.
    const invitation = can(context.facts, 'invitation', 'read');
    const [revisions, deliveries, events, dishes] = await Promise.all([
      this.db.responseRevision.findMany({ where: { householdId } }),
      invitation ? this.db.deliveryLog.findMany({ where: { householdId } }) : [],
      this.db.event.findMany({ where: { weddingId }, orderBy: { sortOrder: 'asc' } }),
      // Deleted dishes too: older entries still name them.
      this.db.menuOption.findMany({ where: { weddingId } }),
    ]);
    const regroups = await this.db.activityLog.findMany({
      where: {
        weddingId,
        entityType: 'household',
        OR: [
          { action: { in: ['household.split', 'household.merged'] }, entityId: householdId },
          { action: 'household.split', meta: { path: ['newHouseholdId'], equals: householdId } },
        ],
      },
    });
    const moves = regroups.map((row) => {
      const meta = row.meta as {
        newHouseholdId?: string;
        sourceHouseholdId?: string;
        guests: number;
      };
      const madeHere = meta.newHouseholdId === householdId;
      const event = row.action === 'household.merged' ? 'merged' : madeHere ? 'splitFrom' : 'split';
      const otherId = madeHere ? row.entityId! : (meta.newHouseholdId ?? meta.sourceHouseholdId!);
      return { row, event, otherId, guests: meta.guests } as const;
    });
    const others = await this.db.household.findMany({
      where: { weddingId, id: { in: moves.map((m) => m.otherId) } },
      select: { id: true, name: true },
    });
    const users = await this.db.user.findMany({
      where: {
        id: {
          in: [...revisions, ...deliveries, ...regroups].flatMap((r) =>
            r.actorUserId ? [r.actorUserId] : [],
          ),
        },
      },
      select: { id: true, name: true },
    });
    const byName = (userId: string | null) => users.find((u) => u.id === userId)?.name ?? null;

    const all: HistoryEntryDto[] = [];
    for (const row of revisions) {
      // That a note exists is dietary data too.
      const changes = (row.changes as unknown as ResponseChange[]).filter(
        (change) => dietary || change.field !== 'dietary',
      );
      if (changes.length === 0) continue;
      all.push({
        id: `response:${row.id}`,
        at: row.createdAt.toISOString(),
        kind: 'response',
        actorType: row.actorType,
        byName: byName(row.actorUserId),
        changes,
      });
    }
    for (const row of deliveries) {
      all.push({
        id: `delivery:${row.id}`,
        at: row.createdAt.toISOString(),
        kind: 'delivery',
        channel: row.channel,
        purpose: row.purpose,
        status: row.status,
        errorCode: row.errorCode,
        byName: byName(row.actorUserId),
      });
    }
    if (invitation) {
      const link = (id: string, at: Date, event: 'issued' | 'revoked' | 'opened') =>
        all.push({ id, at: at.toISOString(), kind: 'link', event });
      for (const token of household.inviteTokens) {
        link(`issued:${token.id}`, token.createdAt, 'issued');
        if (token.revokedAt) link(`revoked:${token.id}`, token.revokedAt, 'revoked');
      }
      if (household.firstOpenedAt) {
        link(`opened:${household.id}`, household.firstOpenedAt, 'opened');
      }
    }
    for (const { row, event, otherId, guests } of moves) {
      all.push({
        id: `regroup:${row.id}`,
        at: row.createdAt.toISOString(),
        kind: 'regroup',
        event,
        otherName: others.find((h) => h.id === otherId)?.name ?? '',
        guests,
        byName: byName(row.actorUserId) ?? row.actorLabel,
      });
    }
    all.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));

    let start = 0;
    if (query.before) {
      const index = all.findIndex((entry) => entry.id === query.before);
      if (index < 0) throw new AppError('not_found');
      start = index + 1;
    }
    const entries = all.slice(start, start + query.limit);
    return {
      householdId,
      entries,
      nextBefore: all.length > start + query.limit ? entries.at(-1)!.id : null,
      events: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        title: (e.title ?? null) as LocalizedText | null,
      })),
      dishes: dishes.map((d) => ({ id: d.id, label: d.label as LocalizedText })),
    };
  }
}

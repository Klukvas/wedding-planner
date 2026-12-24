import { Inject, Injectable } from '@nestjs/common';
import type { ActorType, Db, DbClient, Prisma } from '@wp/db';
import { DB } from './tokens.js';

export interface ActivityEntry {
  weddingId?: string;
  studioId?: string;
  actor: { type: ActorType; userId?: string; label?: string };
  /** "<entity>.<verb>", e.g. "guest.updated". */
  action: string;
  entityType: string;
  entityId?: string;
  /** Field names and harmless values only. Never dietary text, tokens or contacts. */
  meta?: Prisma.InputJsonValue;
}

@Injectable()
export class ActivityLog {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Pass the transaction client so the entry commits together with the change. */
  async record(entry: ActivityEntry, client: DbClient = this.db): Promise<void> {
    await client.activityLog.create({
      data: {
        weddingId: entry.weddingId,
        studioId: entry.studioId,
        actorType: entry.actor.type,
        actorUserId: entry.actor.userId,
        actorLabel: entry.actor.label,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        meta: entry.meta,
      },
    });
  }
}

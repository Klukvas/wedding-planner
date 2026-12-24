import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { Db } from '@wp/db';
import { DB } from './tokens.js';

export interface NotificationRef {
  /** Unique per message and target date, e.g. "reminder:<householdId>:2027-05-01:3". */
  key: string;
  kind: string;
  weddingId?: string;
}

/**
 * At-most-once sending on top of at-least-once jobs: a message is claimed with a lease,
 * marked sent after delivery, and can be taken over only when a claim expired unsent.
 * `attempts` numbers the claims, so a holder that was taken over can no longer write.
 */
@Injectable()
export class NotificationLease {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Returns false when the message was already sent or somebody else is sending it. */
  async runOnce(
    ref: NotificationRef,
    send: (idempotencyKey: string) => Promise<string | void>,
    leaseSeconds: number = LIMITS.notificationLeaseSeconds,
  ): Promise<boolean> {
    const claimed = await this.db.$queryRaw<{ id: string; attempts: number }[]>`
      INSERT INTO "NotificationLog" ("id", "key", "kind", "status", "leaseUntil", "weddingId")
      VALUES (${randomUUID()}, ${ref.key}, ${ref.kind}, 'pending',
              now() + make_interval(secs => ${leaseSeconds}::int), ${ref.weddingId ?? null})
      ON CONFLICT ("key") DO UPDATE
        SET "leaseUntil" = EXCLUDED."leaseUntil", "attempts" = "NotificationLog"."attempts" + 1
        WHERE "NotificationLog"."status" = 'pending' AND "NotificationLog"."leaseUntil" <= now()
      RETURNING "id", "attempts"`;
    const claim = claimed[0];
    if (!claim) return false;
    const { id, attempts } = claim;
    let providerMessageId: string | void;
    try {
      providerMessageId = await send(ref.key);
    } catch (error) {
      await this.db.$executeRaw`
        UPDATE "NotificationLog" SET "leaseUntil" = now()
        WHERE "id" = ${id} AND "attempts" = ${attempts}`;
      throw error;
    }
    await this.db.notificationLog.updateMany({
      where: { id, attempts },
      data: { status: 'sent', sentAt: new Date(), providerMessageId: providerMessageId || null },
    });
    return true;
  }
}

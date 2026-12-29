import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '@wp/db';
import { BrevoRefusal } from './brevo.js';
import {
  MailOutcomeUnknown,
  MailRateLimited,
  type MailMessage,
  type MailProvider,
} from './mail.js';

const busy = () => new Error('Brevo dispatch in progress');

/** Independent of business leases. The committed row id is the wire UUID across retries. */
export class BrevoReceipts implements MailProvider {
  constructor(
    private readonly db: Db,
    private readonly raw: MailProvider,
  ) {}

  async send(message: MailMessage): Promise<{ id: string }> {
    const logical = message.idempotencyKey ?? randomUUID();
    const key = 'brevo:' + createHash('sha256').update(logical).digest('hex');
    const row = await this.db.notificationLog.findUnique({ where: { key } });
    if (row?.status === 'sent') {
      if (!row.providerMessageId) throw new MailOutcomeUnknown();
      return { id: row.providerMessageId };
    }

    const id = row?.id ?? randomUUID();
    const attempts = (row?.attempts ?? 0) + 1;
    let claimed: number;
    if (!row) {
      claimed = await this.db.$executeRaw`
        INSERT INTO "NotificationLog" ("id", "key", "kind", "status", "createdAt", "leaseUntil")
        SELECT ${id}, ${key}, 'brevo', 'pending', started, started + interval '60 seconds'
        FROM (SELECT clock_timestamp() AS started) AS dispatch
        ON CONFLICT ("key") DO NOTHING`;
    } else {
      // Lock first: the wait itself can consume the rest of the retry window.
      claimed = await this.db.$executeRaw`
        WITH locked AS (
          SELECT "id", "leaseUntil", "createdAt" FROM "NotificationLog"
          WHERE "id" = ${id} AND "attempts" = ${row.attempts} AND "status" = 'pending'
          FOR UPDATE
        )
        UPDATE "NotificationLog" AS log
        SET "attempts" = ${attempts}, "leaseUntil" = clock_timestamp() + interval '60 seconds'
        FROM locked WHERE log."id" = locked."id"
          AND locked."leaseUntil" <= clock_timestamp()
          AND locked."createdAt" > clock_timestamp() - interval '25 minutes'`;
    }

    const where = { id, attempts };
    let result: { id: string };
    // Charge the full query round trip in case the worker stalls after PostgreSQL evaluates it.
    const started = performance.now();
    const [claim] = await this.db.$queryRaw<
      { attempts: number; windowMs: number; leaseMs: number }[]
    >`
      SELECT "attempts",
             date_part('epoch', "createdAt" + interval '25 minutes' - clock_timestamp()) * 1000 AS "windowMs",
             date_part('epoch', "leaseUntil" - clock_timestamp()) * 1000 AS "leaseMs"
      FROM "NotificationLog" WHERE "id" = ${id} AND "status" = 'pending'`;
    const elapsed = performance.now() - started;
    if (claim && claim.windowMs - elapsed <= 0) throw new MailOutcomeUnknown();
    if (!claimed || claim?.attempts !== attempts || claim.leaseMs - elapsed < 15_000) throw busy();
    try {
      result = await this.raw.send({ ...message, idempotencyKey: id });
    } catch (error) {
      // A later refusal cannot rule out acceptance on an earlier attempt.
      if (attempts === 1 && (error instanceof BrevoRefusal || error instanceof MailRateLimited)) {
        await this.db.notificationLog.deleteMany({ where });
      } else {
        await this.db.$executeRaw`
          UPDATE "NotificationLog" SET "leaseUntil" = clock_timestamp()
          WHERE "id" = ${id} AND "attempts" = ${attempts}`;
      }
      throw error;
    }
    await this.db.notificationLog.updateMany({
      where,
      data: { status: 'sent', sentAt: new Date(), providerMessageId: result.id },
    });
    return result;
  }
}

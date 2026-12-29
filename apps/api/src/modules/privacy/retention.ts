/**
 * Months after the wedding the couple is told that sensitive data and contacts are about to go,
 * and two weeks later they go. Moving the date moves both. Mail that cannot be delivered does
 * not keep the data for ever: the two weeks then run from the first attempt, and the operator
 * is told. Households the couple deleted lose their contacts a month after.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { retentionDates } from '@wp/core/entitlements';
import { addDays, addMonths, fromDbDate, type LocalDate, toDbDate, todayIn } from '@wp/core/time';
import type { Db, Prisma } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { NotificationLease } from '../../infra/notification-lease.js';
import { DB, LOGGER, REPORTER } from '../../infra/tokens.js';
import { lockWedding, transact } from '../../infra/transaction.js';
import { OperatorAlert, type ErrorReporter } from '../../providers/sentry.js';
import { sweepPreviews } from '../guests/import-store.js';
import { eraseDayContacts } from './day-contacts.js';
import { DeletionService } from './deletion.service.js';
import { dropDietExports, DietExports } from './diet-exports.js';
import { purgeWedding } from './erase.js';
import { formatDate, PrivacyMail } from './privacy-mail.js';

const DAY_MS = 86_400_000;
const PAGE = 200;
const PURGE_TIMEOUT_MS = 60_000;

const CANDIDATE = {
  id: true,
  date: true,
  timezone: true,
  retentionNoticeAt: true,
  retentionNoticeTriedAt: true,
  purgedAt: true,
} as const;

interface Candidate {
  id: string;
  date: Date;
  timezone: string;
  retentionNoticeAt: Date | null;
  retentionNoticeTriedAt?: Date | null;
  purgedAt: Date | null;
}

export type RetentionStep = 'notice' | 'purge' | null;

/**
 * The day a letter sent at `from` names: two weeks of calendar days in the wedding's time, so a
 * clock change cannot move it, and never before the clean-up day of the date.
 */
function namedDay(purgeOn: LocalDate, timezone: string, from: Date): LocalDate {
  const earliest = addDays(todayIn(timezone, from), LIMITS.retentionNoticeDaysBefore);
  return purgeOn > earliest ? purgeOn : earliest;
}

/** The notice about the date as it is now, with the day its letter named; an older one is gone. */
export function currentNotice(
  wedding: Pick<Candidate, 'date' | 'timezone' | 'retentionNoticeAt'>,
): { sentAt: Date; purgeOn: LocalDate } | null {
  const { purgeOn, noticeOn } = retentionDates(fromDbDate(wedding.date));
  const sentAt = wedding.retentionNoticeAt;
  if (!sentAt || todayIn(wedding.timezone, sentAt) < noticeOn) return null;
  return { sentAt, purgeOn: namedDay(purgeOn, wedding.timezone, sentAt) };
}

export function retentionStep(wedding: Omit<Candidate, 'id'>, now: Date): RetentionStep {
  const { purgeOn, noticeOn } = retentionDates(fromDbDate(wedding.date));
  const today = todayIn(wedding.timezone, now);
  const day = (at: Date) => todayIn(wedding.timezone, at);
  if (today < noticeOn || (wedding.purgedAt && day(wedding.purgedAt) >= purgeOn)) return null;
  // What happened before the date was moved does not count.
  const noticed = currentNotice(wedding);
  const tried = wedding.retentionNoticeTriedAt;
  const started = noticed?.sentAt ?? (tried && day(tried) >= noticeOn ? tried : null);
  if (started && today >= namedDay(purgeOn, wedding.timezone, started)) return 'purge';
  return noticed ? null : 'notice';
}

@Injectable()
export class Retention implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly lease: NotificationLease,
    private readonly mail: PrivacyMail,
    private readonly deletions: DeletionService,
    private readonly cron: CronRegistry,
    @Inject(REPORTER) private readonly reporter: ErrorReporter,
    private readonly dietExports: DietExports,
  ) {}

  onModuleInit(): void {
    this.cron.register('privacy-retention', (now, signal) => this.run(now, signal));
  }

  async run(now: Date, signal?: AbortSignal): Promise<void> {
    // Expired previews are never read again; this gives their room back.
    await sweepPreviews(this.db).catch((error: unknown) => {
      this.logger.error({ err: error }, 'Expired guest list previews not removed');
    });
    await this.forgetDeletedHouseholds(now);
    // Two days of slack cover every timezone; the step decides exactly.
    const latest = addDays(
      addMonths(todayIn('UTC', now), -LIMITS.retentionMonths),
      LIMITS.retentionNoticeDaysBefore + 3,
    );
    let after: string | undefined;
    for (;;) {
      const page: Candidate[] = await this.db.wedding.findMany({
        where: { date: { lte: toDbDate(latest) }, ...(after ? { id: { gt: after } } : {}) },
        select: CANDIDATE,
        orderBy: { id: 'asc' },
        take: PAGE,
      });
      for (const wedding of page) {
        if (signal?.aborted) return;
        try {
          const step = retentionStep(wedding, now);
          if (step === 'notice') await this.notify(wedding, now);
          if (step === 'purge') await this.purge(wedding, now);
        } catch (error) {
          this.logger.error({ err: error, weddingId: wedding.id }, 'Retention failed');
        }
      }
      if (page.length < PAGE) return;
      after = page.at(-1)!.id;
    }
  }

  /** Deleting can be undone for a while; after that nobody has a use for the contacts. */
  private async forgetDeletedHouseholds(now: Date): Promise<void> {
    const gone = {
      deletedAt: { lte: new Date(now.getTime() - LIMITS.deletionGraceDays * DAY_MS) },
    };
    // Also cover removals made while an older release was running.
    const filter = { guest: { OR: [gone, { household: gone }] } };
    const affected = await this.db.dayContact.findMany({
      where: filter,
      select: { weddingId: true },
      distinct: ['weddingId'],
    });
    for (const { weddingId } of affected) {
      await transact(this.db, async (tx) => {
        await lockWedding(tx, weddingId);
        await eraseDayContacts(tx, weddingId, filter, { at: now });
      });
    }
    await this.db.household.updateMany({
      where: {
        ...gone,
        OR: [{ phoneE164: { not: null } }, { email: { not: null } }, { note: { not: null } }],
      },
      data: { phoneE164: null, email: null, note: null },
    });
    await this.forgetDeletedNotes({ guest: gone });
    await this.db.guest.updateMany({
      where: { ...gone, logisticsNote: { not: null } },
      data: { logisticsNote: null },
    });
  }

  /** Deleting a guest already withdraws the note; one that still has its text takes the files. */
  private async forgetDeletedNotes(where: Prisma.DietaryNoteWhereInput): Promise<void> {
    const held = await this.db.dietaryNote.findMany({
      where: { ...where, text: { not: null } },
      select: { weddingId: true },
      distinct: ['weddingId'],
    });
    await transact(this.db, async (tx) => {
      await tx.dietaryNote.deleteMany({ where });
      for (const { weddingId } of held) await dropDietExports(tx, weddingId);
    });
    for (const { weddingId } of held) await this.dietExports.removeDropped(weddingId);
  }

  /**
   * The scan read the wedding without a lock: the letter is about the date as it is now. Both
   * writes hold only while the date and timezone are still those of the letter, so a move that
   * lands meanwhile leaves the notice unrecorded and the next scan writes about the new date.
   */
  private async notify(candidate: Candidate, now: Date): Promise<void> {
    const wedding = await this.db.wedding.findUnique({
      where: { id: candidate.id },
      select: CANDIDATE,
    });
    if (!wedding || retentionStep(wedding, now) !== 'notice') return;
    const same = { id: wedding.id, date: wedding.date, timezone: wedding.timezone };
    const { purgeOn, noticeOn } = retentionDates(fromDbDate(wedding.date));
    const tried = wedding.retentionNoticeTriedAt;
    // Written before sending, so a crash cannot restart the two weeks either.
    if (!tried || todayIn(wedding.timezone, tried) < noticeOn) {
      const { count } = await this.db.wedding.updateMany({
        where: same,
        data: { retentionNoticeTriedAt: now },
      });
      if (count === 0) return;
    }
    // A late notice still leaves the full two weeks.
    const day = namedDay(purgeOn, wedding.timezone, now);
    const owners = await this.mail.weddingOwners(wedding.id);
    if (owners.length === 0) {
      return this.undelivered(wedding, now, new Error('Nobody to notify'));
    }
    const keys: string[] = [];
    let failure: unknown;
    for (const owner of owners) {
      const key = `retention-notice:${wedding.id}:${purgeOn}:${wedding.timezone}:${owner.userId}`;
      keys.push(key);
      try {
        await this.lease.runOnce(
          { key, kind: 'retention_notice', weddingId: wedding.id },
          (idempotencyKey) =>
            this.mail.sendNow(
              owner,
              'retentionNotice',
              `/app/w/${wedding.id}/settings`,
              (locale) => ({ date: formatDate(day, locale) }),
              idempotencyKey,
            ),
        );
      } catch (error) {
        failure = error;
      }
    }
    if (failure) return this.undelivered(wedding, now, failure);
    // A letter another worker is still sending is recorded by a later scan, once it went out.
    const sent = await this.db.notificationLog.count({
      where: { key: { in: keys }, status: 'sent' },
    });
    if (sent < keys.length) return;
    await this.db.wedding.updateMany({ where: same, data: { retentionNoticeAt: now } });
  }

  /** The next scan tries again; the operator hears about it once a day. */
  private async undelivered(wedding: Candidate, now: Date, error: unknown): Promise<void> {
    this.logger.error({ err: error, weddingId: wedding.id }, 'Retention notice not delivered');
    const day = todayIn('UTC', now);
    await this.lease.runOnce(
      {
        key: `retention-alert:${wedding.id}:${day}`,
        kind: 'retention_alert',
        weddingId: wedding.id,
      },
      async () => {
        this.reporter.capture(
          new OperatorAlert(`Retention notice not delivered: wedding ${wedding.id}`),
        );
      },
    );
  }

  /** Decided again under the lock the date is written with: a move committed meanwhile wins. */
  private async purge(candidate: Candidate, now: Date): Promise<void> {
    const weddingId = candidate.id;
    const done = await transact(
      this.db,
      async (tx) => {
        await lockWedding(tx, weddingId);
        const wedding = await tx.wedding.findUnique({
          where: { id: weddingId },
          select: CANDIDATE,
        });
        if (!wedding || retentionStep(wedding, now) !== 'purge') return null;
        const files = await purgeWedding(tx, weddingId, now, 'live');
        await tx.deletionRequest.create({
          data: { kind: 'retention', weddingId, executeAt: now, executedAt: now },
        });
        return { files, noticed: currentNotice(wedding) !== null };
      },
      { timeout: PURGE_TIMEOUT_MS },
    );
    if (!done) return;
    const { files: cleanup, noticed } = done;
    if (!noticed) {
      // The report cap may hold the alert back; the log keeps it either way.
      this.logger.error({ weddingId }, 'Data removed without a delivered notice');
      this.reporter.capture(
        new OperatorAlert(`Data removed without a delivered notice: ${weddingId}`),
      );
    }
    await this.dietExports.removeDropped(weddingId);
    await this.deletions.cleanup(cleanup);
  }
}

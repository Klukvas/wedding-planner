/**
 * Months after the wedding the couple is told that sensitive data and contacts are about to go,
 * and two weeks later they go. Moving the date moves both. Mail that cannot be delivered does
 * not keep the data for ever: the two weeks then run from the first attempt, and the operator
 * is told. Households the couple deleted lose their contacts a month after.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { retentionDates } from '@wp/core/entitlements';
import { addDays, addMonths, fromDbDate, toDbDate, todayIn } from '@wp/core/time';
import type { Db, Prisma } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { NotificationLease } from '../../infra/notification-lease.js';
import { DB, LOGGER, REPORTER } from '../../infra/tokens.js';
import { lockWedding, transact } from '../../infra/transaction.js';
import { OperatorAlert, type ErrorReporter } from '../../providers/sentry.js';
import { eraseDayContacts } from './day-contacts.js';
import { DeletionService } from './deletion.service.js';
import { dropDietExports, DietExports } from './diet-exports.js';
import { purgeWedding } from './erase.js';
import { formatDate, PrivacyMail } from './privacy-mail.js';

const DAY_MS = 86_400_000;
const PAGE = 200;

interface Candidate {
  id: string;
  date: Date;
  timezone: string;
  retentionNoticeAt: Date | null;
  retentionNoticeTriedAt?: Date | null;
  purgedAt: Date | null;
}

export type RetentionStep = 'notice' | 'purge' | null;

export function retentionStep(wedding: Omit<Candidate, 'id'>, now: Date): RetentionStep {
  const { purgeOn, noticeOn } = retentionDates(fromDbDate(wedding.date));
  const today = todayIn(wedding.timezone, now);
  const day = (at: Date) => todayIn(wedding.timezone, at);
  if (today < noticeOn || (wedding.purgedAt && day(wedding.purgedAt) >= purgeOn)) return null;
  // What happened before the date was moved does not count.
  const current = (at: Date | null | undefined) => (at && day(at) >= noticeOn ? at : null);
  const noticed = current(wedding.retentionNoticeAt);
  const started = noticed ?? current(wedding.retentionNoticeTriedAt);
  const waited =
    started && now.getTime() - started.getTime() >= LIMITS.retentionNoticeDaysBefore * DAY_MS;
  if (today >= purgeOn && waited) return 'purge';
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
        select: {
          id: true,
          date: true,
          timezone: true,
          retentionNoticeAt: true,
          retentionNoticeTriedAt: true,
          purgedAt: true,
        },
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

  private async notify(wedding: Candidate, now: Date): Promise<void> {
    const { purgeOn, noticeOn } = retentionDates(fromDbDate(wedding.date));
    const tried = wedding.retentionNoticeTriedAt;
    // Written before sending, so a crash cannot restart the two weeks either.
    if (!tried || todayIn(wedding.timezone, tried) < noticeOn) {
      await this.db.wedding.update({
        where: { id: wedding.id },
        data: { retentionNoticeTriedAt: now },
      });
    }
    // A late notice still leaves the full two weeks.
    const earliest = addDays(todayIn(wedding.timezone, now), LIMITS.retentionNoticeDaysBefore);
    const day = purgeOn > earliest ? purgeOn : earliest;
    let failure: unknown;
    for (const owner of await this.mail.weddingOwners(wedding.id)) {
      const key = `retention-notice:${wedding.id}:${purgeOn}:${owner.userId}`;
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
    await this.db.wedding.update({ where: { id: wedding.id }, data: { retentionNoticeAt: now } });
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

  private async purge(wedding: Candidate, now: Date): Promise<void> {
    const weddingId = wedding.id;
    const cleanup = await transact(this.db, async (tx) => {
      const files = await purgeWedding(tx, weddingId, now, 'live');
      await tx.deletionRequest.create({
        data: { kind: 'retention', weddingId, executeAt: now, executedAt: now },
      });
      return files;
    });
    if (!wedding.retentionNoticeAt) {
      this.reporter.capture(
        new OperatorAlert(`Data removed without a delivered notice: ${weddingId}`),
      );
    }
    await this.dietExports.removeDropped(weddingId);
    await this.deletions.cleanup(cleanup);
  }
}

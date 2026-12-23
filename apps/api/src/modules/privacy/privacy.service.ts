/** Exports on request, one guest's erasure, and what the settings page shows. */
import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import type { WeddingPrivacyDto } from '@wp/core/contracts/privacy';
import { retentionDates } from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import { fromDbDate, todayIn } from '@wp/core/time';
import type { Db, User, Wedding } from '@wp/db';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import type { Logger } from '../../common/logger.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import { transact } from '../../infra/transaction.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { DeletionService, deletionState } from './deletion.service.js';
import { DietExports } from './diet-exports.js';
import { eraseGuest } from './erase.js';
import {
  accountData,
  accountEntries,
  weddingData,
  weddingEntries,
  type WeddingData,
} from './export-data.js';
import { zip, type ZipEntry } from './zip.js';

const SENSITIVE_FOR_MS = 86_400_000;

export interface Download {
  name: string;
  type: string;
  stream: Readable;
}

@Injectable()
export class PrivacyService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly activity: ActivityLog,
    private readonly deletions: DeletionService,
    private readonly dietExports: DietExports,
  ) {}

  async wedding(wedding: Wedding): Promise<WeddingPrivacyDto> {
    return {
      deletion: deletionState(await this.deletions.weddingRequest(wedding.id)),
      retention: {
        date: retentionDates(fromDbDate(wedding.date)).purgeOn,
        noticeSentAt: wedding.retentionNoticeAt?.toISOString() ?? null,
        purgedAt: wedding.purgedAt?.toISOString() ?? null,
      },
    };
  }

  private archive(name: string, entries: Iterable<ZipEntry>): Download {
    return { name, type: 'application/zip', stream: Readable.from(zip(entries)) };
  }

  async weddingExport(
    { wedding, facts }: WeddingContext,
    { user }: SessionContext,
  ): Promise<Download> {
    const data = await weddingData(this.db, wedding.id, {
      payments: facts.membership?.role === 'couple',
    });
    const now = new Date();
    const expiresAt = data.containsDietary ? new Date(now.getTime() + SENSITIVE_FOR_MS) : null;
    await transact(this.db, async (tx) => {
      await tx.exportJob.create({
        data: {
          weddingId: wedding.id,
          kind: 'wedding_data',
          status: 'done',
          containsSensitive: data.containsDietary,
          requestedByUserId: user.id,
          startedAt: now,
          finishedAt: now,
          expiresAt,
        },
      });
      await this.record(tx, wedding.id, user, 'privacy.exported', 'wedding', wedding.id);
    });
    const mark = expiresAt ? `-sensitive-delete-after-${todayIn(wedding.timezone, expiresAt)}` : '';
    return this.archive(
      `wedding-${todayIn(wedding.timezone, now)}${mark}.zip`,
      weddingEntries(data, this.storage, this.logger),
    );
  }

  private record(
    client: Parameters<ActivityLog['record']>[1],
    weddingId: string,
    user: User,
    action: string,
    entityType: string,
    entityId: string,
  ) {
    return this.activity.record(
      {
        weddingId,
        actor: { type: 'user', userId: user.id, label: user.name },
        action,
        entityType,
        entityId,
      },
      client,
    );
  }

  async guestExport(
    { wedding }: WeddingContext,
    { user }: SessionContext,
    guestId: string,
  ): Promise<Download> {
    const weddingId = wedding.id;
    const guest = await this.db.guest.findFirst({
      where: { id: guestId, weddingId },
      include: {
        household: true,
        responses: {
          include: { event: { select: { kind: true, date: true } }, menuOption: true },
        },
        dietaryNote: true,
        assignments: { include: { element: { select: { tableLabel: true } } } },
      },
    });
    if (!guest) throw new AppError('not_found');
    const revisions = await this.db.responseRevision.findMany({
      where: { householdId: guest.householdId },
      orderBy: { seq: 'asc' },
    });
    const withdrawals = await this.db.deletionRequest.findMany({
      where: { kind: 'dietary_withdrawal', guestId },
      orderBy: { executedAt: 'asc' },
      select: { executedAt: true, requestedByUserId: true },
    });
    const { household, dietaryNote, responses, assignments, ...person } = guest;
    const history = revisions.flatMap((revision) =>
      (revision.changes as { guestId: string | null }[])
        .filter((change) => change.guestId === guestId)
        .map((change) => ({ at: revision.createdAt, by: revision.actorType, ...change })),
    );
    const report = {
      guest: person,
      household: {
        name: household.name,
        phone: household.phoneE164,
        email: household.email,
        note: household.note,
      },
      responses,
      seats: assignments,
      dietary: dietaryNote,
      consentLog: {
        current: dietaryNote && {
          consentAt: dietaryNote.consentAt,
          consentVersion: dietaryNote.consentVersion,
          consentSource: dietaryNote.consentSource,
          consentLocale: dietaryNote.consentLocale,
          withdrawnAt: dietaryNote.withdrawnAt,
        },
        withdrawals: withdrawals.map((w) => ({
          at: w.executedAt,
          by: w.requestedByUserId ? 'couple' : 'guest',
        })),
        changes: history.filter((h) => 'field' in h && h.field === 'dietary'),
      },
      history,
    };
    await this.record(this.db, weddingId, user, 'privacy.guest_exported', 'guest', guestId);
    return {
      name: 'guest-data-sensitive.json',
      type: 'application/json; charset=utf-8',
      stream: Readable.from([Buffer.from(JSON.stringify(report, null, 2), 'utf8')]),
    };
  }

  async eraseGuest(weddingId: string, guestId: string, user: User): Promise<void> {
    const now = new Date();
    const cleanup = await transact(this.db, async (tx) => {
      const files = await eraseGuest(tx, weddingId, guestId);
      if (!files) throw new AppError('not_found');
      await tx.deletionRequest.create({
        data: {
          kind: 'guest',
          weddingId,
          guestId,
          requestedByUserId: user.id,
          executeAt: now,
          executedAt: now,
        },
      });
      await this.record(tx, weddingId, user, 'privacy.guest_erased', 'guest', guestId);
      return files;
    });
    // The person is erased; a file that cannot be removed now goes with the cleanup scan.
    await this.dietExports.removeDropped(weddingId);
    await this.deletions
      .cleanup(cleanup)
      .catch((error: unknown) => this.logger.error({ err: error }, 'Export removal failed'));
  }

  async accountExport(userId: string): Promise<Download> {
    const account = await accountData(this.db, userId);
    const couple = await this.db.weddingMember.findMany({
      where: { userId, role: 'couple' },
      select: { weddingId: true },
    });
    const weddings: { weddingId: string; data: WeddingData }[] = [];
    for (const { weddingId } of couple) {
      weddings.push({
        weddingId,
        data: await weddingData(this.db, weddingId, { payments: true }),
      });
    }
    const { storage, logger } = this;
    function* entries(): Generator<ZipEntry> {
      yield* accountEntries(account);
      for (const { weddingId, data } of weddings) {
        yield* weddingEntries(data, storage, logger, `weddings/${weddingId}/`);
      }
    }
    const sensitive = weddings.some((w) => w.data.containsDietary);
    await this.db.exportJob.create({
      data: {
        kind: 'account_data',
        status: 'done',
        containsSensitive: sensitive,
        requestedByUserId: userId,
        startedAt: new Date(),
        finishedAt: new Date(),
        expiresAt: sensitive ? new Date(Date.now() + SENSITIVE_FOR_MS) : null,
      },
    });
    return this.archive(
      `account-${todayIn('UTC', new Date())}${sensitive ? '-sensitive' : ''}.zip`,
      entries(),
    );
  }
}

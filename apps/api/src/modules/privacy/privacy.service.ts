/** Exports on request, one guest's erasure, and what the settings page shows. */
import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import type { WeddingPrivacyDto } from '@wp/core/contracts/privacy';
import { retentionDates } from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import { can, decide } from '@wp/core/policy';
import { fromDbDate, todayIn } from '@wp/core/time';
import type { Db, User, Wedding } from '@wp/db';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import { WeddingAccessService } from '../../access/wedding-access.js';
import type { Logger } from '../../common/logger.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import { briefly } from '../../infra/stored-files.js';
import { transact, type Tx } from '../../infra/transaction.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { lockGuestAccess } from '../guests/removal.js';
import { visibleContacts } from '../timeline/contact-view.js';
import { DeletionService, deletionState } from './deletion.service.js';
import { DietExports } from './diet-exports.js';
import { eraseGuest } from './erase.js';
import { dietReport } from './guest-report.js';
import { currentNotice } from './retention.js';
import {
  accountData,
  accountEntries,
  weddingData,
  weddingEntries,
  type WeddingData,
} from './export-data.js';
import { zip, type ZipEntry } from './zip.js';

const exportSnapshot = { isolationLevel: 'RepeatableRead', timeout: 60_000 } as const;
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
    private readonly access: WeddingAccessService,
    private readonly activity: ActivityLog,
    private readonly deletions: DeletionService,
    private readonly dietExports: DietExports,
  ) {}

  async wedding(wedding: Wedding): Promise<WeddingPrivacyDto> {
    // A notice about an earlier date says nothing about this one; a late one named a later day.
    const notice = currentNotice(wedding);
    return {
      deletion: deletionState(await this.deletions.weddingRequest(wedding.id)),
      retention: {
        date: notice?.purgeOn ?? retentionDates(fromDbDate(wedding.date)).purgeOn,
        noticeSentAt: notice?.sentAt.toISOString() ?? null,
        purgedAt: wedding.purgedAt?.toISOString() ?? null,
      },
    };
  }

  private archive(name: string, entries: Iterable<ZipEntry>): Download {
    return { name, type: 'application/zip', stream: Readable.from(zip(entries)) };
  }

  private async exportAccess(
    tx: Tx,
    weddingId: string,
    userId: string,
    section: 'settings' | 'dietary',
  ) {
    const current = await this.access.load(weddingId, userId, tx);
    if (!current) throw new AppError('not_found');
    const decision = decide(current.facts, section, 'read');
    if (!decision.allowed) {
      throw new AppError(decision.reason === 'no_access' ? 'not_found' : decision.reason);
    }
    if (section === 'settings' && !can(current.facts, 'timeline', 'read')) {
      throw new AppError('forbidden');
    }
    return current;
  }

  async weddingExport(
    { wedding: { id } }: WeddingContext,
    { user }: SessionContext,
  ): Promise<Download> {
    const { data, wedding, now, expiresAt } = await this.db.$transaction(async (tx) => {
      const { wedding, facts } = await this.exportAccess(tx, id, user.id, 'settings');
      const data = await weddingData(tx, id, { payments: facts.membership?.role === 'couple' });
      const now = new Date();
      const expiresAt = data.containsDietary ? new Date(now.getTime() + SENSITIVE_FOR_MS) : null;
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
      return { data, wedding, now, expiresAt };
    }, exportSnapshot);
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
    const report = await this.db.$transaction(async (tx) => {
      const { facts } = await this.exportAccess(tx, weddingId, user.id, 'dietary');
      if (!can(facts, 'guests', 'read')) {
        // Diets without the guest list: the person's diet record only, as the screen shows it.
        const report = await dietReport(tx, weddingId, guestId);
        if (!report) throw new AppError('not_found');
        await this.record(tx, weddingId, user, 'privacy.guest_exported', 'guest', guestId);
        return report;
      }
      const guest = await tx.guest.findFirst({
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
      const revisions = await tx.responseRevision.findMany({
        where: { householdId: guest.householdId },
        orderBy: { seq: 'asc' },
      });
      const withdrawals = await tx.deletionRequest.findMany({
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
        dayContacts:
          can(facts, 'timeline', 'read') && can(facts, 'guests', 'read')
            ? await tx.dayContact.findMany({
                where: { ...visibleContacts(weddingId), guestId },
                select: {
                  name: true,
                  role: true,
                  company: true,
                  phoneE164: true,
                  email: true,
                  arrivalTime: true,
                  callFor: true,
                },
                orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
              })
            : undefined,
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
      await this.record(tx, weddingId, user, 'privacy.guest_exported', 'guest', guestId);
      return report;
    }, exportSnapshot);
    return {
      name: 'guest-data-sensitive.json',
      type: 'application/json; charset=utf-8',
      stream: Readable.from([Buffer.from(JSON.stringify(report, null, 2), 'utf8')]),
    };
  }

  async eraseGuest(
    context: WeddingContext,
    guestId: string,
    user: User,
    confirmedDayContacts = 0,
  ): Promise<void> {
    const now = new Date();
    const weddingId = context.wedding.id;
    const cleanup = await transact(this.db, async (tx) => {
      await lockGuestAccess(tx, this.access, context, user.id, 'erase');
      const files = await eraseGuest(tx, weddingId, guestId, {
        confirmedDayContacts,
        at: now,
        requestedByUserId: user.id,
      });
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
    await Promise.all([
      this.dietExports.removeDropped(weddingId),
      briefly(this.deletions.cleanup(cleanup)),
    ]);
  }

  async accountExport(userId: string): Promise<Download> {
    const { account, weddings, sensitive } = await this.db.$transaction(async (tx) => {
      const account = await accountData(tx, userId);
      const weddings: { weddingId: string; data: WeddingData }[] = [];
      for (const { weddingId, role } of account.weddings) {
        if (role !== 'couple') continue;
        await this.exportAccess(tx, weddingId, userId, 'settings');
        weddings.push({
          weddingId,
          data: await weddingData(tx, weddingId, { payments: true }),
        });
      }
      const sensitive = weddings.some((w) => w.data.containsDietary);
      await tx.exportJob.create({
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
      return { account, weddings, sensitive };
    }, exportSnapshot);
    const { storage, logger } = this;
    function* entries(): Generator<ZipEntry> {
      yield* accountEntries(account);
      for (const { weddingId, data } of weddings) {
        yield* weddingEntries(data, storage, logger, `weddings/${weddingId}/`);
      }
    }
    return this.archive(
      `account-${todayIn('UTC', new Date())}${sensitive ? '-sensitive' : ''}.zip`,
      entries(),
    );
  }
}

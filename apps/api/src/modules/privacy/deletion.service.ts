/** Deletion of a wedding or an account: request, thirty days with a way back, execution. */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type {
  AccountBlockerDto,
  AccountPrivacyDto,
  DeletionStateDto,
} from '@wp/core/contracts/privacy';
import { AppError } from '@wp/core/errors';
import { todayIn } from '@wp/core/time';
import type { Db, DbClient, DeletionRequest, Prisma, User } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { describeError } from '../../common/safe-error.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import { removeEach } from '../../infra/stored-files.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { StudiosService } from '../studios/studios.service.js';
import { eraseUser, eraseWedding, type StorageCleanup } from './erase.js';
import { DeletionJournal } from './journal.js';
import { formatDate, PrivacyMail } from './privacy-mail.js';

const DAY_MS = 86_400_000;
/** While billed: deletion would leave a subscription charging for nothing. */
const BILLED = ['trialing', 'active', 'past_due', 'unpaid', 'paused'] as const;
/** Storage removal is repeated this long, in case the process died right after the commit. */
const SWEEP_MS = 2 * DAY_MS;

const pending = { cancelledAt: null, executedAt: null } satisfies Prisma.DeletionRequestWhereInput;

export const deletionState = (request: DeletionRequest | null): DeletionStateDto | null =>
  request && {
    requestedAt: request.requestedAt.toISOString(),
    executeAt: request.executeAt.toISOString(),
  };

@Injectable()
export class DeletionService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly activity: ActivityLog,
    private readonly studios: StudiosService,
    private readonly mail: PrivacyMail,
    private readonly journal: DeletionJournal,
    private readonly cron: CronRegistry,
  ) {}

  onModuleInit(): void {
    this.cron.register('privacy-deletions', (now, signal) => this.executeDue(now, signal));
    // Registered after the executor, so what it did is copied out in the same run.
    this.cron.register('privacy-journal', () => this.journal.sync());
  }

  /**
   * False when the storage did not confirm every removal. The rows of the files stay, and the
   * cleanup scan tries them again for as long as it takes.
   */
  async cleanup({ keys, prefixes }: StorageCleanup, signal?: AbortSignal): Promise<boolean> {
    let confirmed = true;
    const removals = [
      ...keys.map((key) => () => this.storage.delete(key, signal)),
      ...prefixes.map((prefix) => () => this.storage.deletePrefix(prefix, signal)),
    ];
    await removeEach(
      removals,
      async (remove) => {
        try {
          await remove();
        } catch (error) {
          confirmed = false;
          this.logger.error({ err: describeError(error) }, 'Storage removal failed');
        }
      },
      signal,
    );
    return confirmed && !signal?.aborted;
  }

  weddingRequest(weddingId: string, client: DbClient = this.db) {
    return client.deletionRequest.findFirst({ where: { ...pending, kind: 'wedding', weddingId } });
  }

  private accountRequest(userId: string, client: DbClient = this.db) {
    return client.deletionRequest.findFirst({ where: { ...pending, kind: 'account', userId } });
  }

  private executeAt(): Date {
    return new Date(Date.now() + LIMITS.deletionGraceDays * DAY_MS);
  }

  async requestWedding(weddingId: string, user: User): Promise<DeletionStateDto> {
    const { request, created } = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      const open = await this.weddingRequest(weddingId, tx);
      if (open) return { request: open, created: false };
      const request = await tx.deletionRequest.create({
        data: {
          kind: 'wedding',
          weddingId,
          requestedByUserId: user.id,
          executeAt: this.executeAt(),
        },
      });
      await this.record(tx, weddingId, user, 'privacy.deletion_requested');
      return { request, created: true };
    });
    if (created) {
      const day = request.executeAt.toISOString();
      for (const owner of await this.mail.weddingOwners(weddingId)) {
        await this.mail.enqueue(owner, 'weddingDeletion', `/app/w/${weddingId}/settings`, (l) => ({
          date: formatDate(day, l),
        }));
      }
    }
    return deletionState(request)!;
  }

  async cancelWedding(weddingId: string, user: User): Promise<void> {
    await transact(this.db, async (tx) => {
      const { count } = await tx.deletionRequest.updateMany({
        where: { ...pending, kind: 'wedding', weddingId },
        data: { cancelledAt: new Date() },
      });
      if (count === 0) throw new AppError('not_found', 'No deletion is waiting');
      await this.record(tx, weddingId, user, 'privacy.deletion_cancelled');
    });
  }

  private record(tx: Tx, weddingId: string, user: User, action: string) {
    return this.activity.record(
      {
        weddingId,
        actor: { type: 'user', userId: user.id, label: user.name },
        action,
        entityType: 'wedding',
        entityId: weddingId,
      },
      tx,
    );
  }

  /** What stands between this person and the deletion of their account. */
  async blockers(userId: string, client: DbClient = this.db): Promise<AccountBlockerDto[]> {
    const owned = await client.studioMember.findMany({
      where: { userId, role: 'owner' },
      select: {
        studio: {
          select: {
            id: true,
            members: { select: { userId: true, role: true } },
            subscriptions: { select: { status: true, paymentHeld: true } },
          },
        },
      },
    });
    // Studios that would go with the account: no one else in them.
    const alone = owned.filter((m) => m.studio.members.length === 1).map((m) => m.studio.id);
    const billed = owned
      .filter((m) => m.studio.members.every((x) => x.userId === userId || x.role !== 'owner'))
      .filter((m) =>
        m.studio.subscriptions.some((s) => s.paymentHeld || BILLED.includes(s.status as never)),
      )
      .map((m) => m.studio.id);
    const abandoned = owned
      .filter(
        (m) =>
          m.studio.members.length > 1 &&
          m.studio.members.every((x) => x.userId === userId || x.role !== 'owner'),
      )
      .map((m) => m.studio.id);
    const sole = await client.wedding.findMany({
      where: {
        AND: [
          {
            OR: [
              {
                members: {
                  some: { userId, role: 'couple' },
                  none: { role: 'couple', userId: { not: userId } },
                },
                studioLinks: {
                  none: { unlinkedAt: null, studioId: { not: null, notIn: alone } },
                },
              },
              // Couple-less weddings of a studio that is about to disappear.
              {
                members: { none: { role: 'couple' } },
                studioLinks: { some: { unlinkedAt: null, studioId: { in: alone } } },
              },
            ],
          },
        ],
      },
      select: { id: true },
    });
    const leaving = new Set(
      (
        await client.deletionRequest.findMany({
          where: { ...pending, kind: 'wedding', weddingId: { in: sole.map((w) => w.id) } },
          select: { weddingId: true },
        })
      ).map((r) => r.weddingId),
    );
    const found: AccountBlockerDto[] = [
      { reason: 'subscription', ids: billed },
      { reason: 'studio_owner', ids: abandoned },
      { reason: 'sole_owner', ids: sole.map((w) => w.id).filter((id) => !leaving.has(id)) },
    ];
    return found.filter((blocker) => blocker.ids.length > 0);
  }

  async account(userId: string): Promise<AccountPrivacyDto> {
    const [request, blockers] = await Promise.all([
      this.accountRequest(userId),
      this.blockers(userId),
    ]);
    return { deletion: deletionState(request), blockers };
  }

  async requestAccount(user: User): Promise<DeletionStateDto> {
    const { request, created } = await transact(this.db, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${user.id} FOR NO KEY UPDATE`;
      const open = await this.accountRequest(user.id, tx);
      if (open) return { request: open, created: false };
      const blockers = await this.blockers(user.id, tx);
      if (blockers.length > 0) {
        throw new AppError('conflict', 'The account cannot be deleted yet', {
          reason: blockers[0]!.reason,
          blockers,
        });
      }
      const request = await tx.deletionRequest.create({
        data: {
          kind: 'account',
          userId: user.id,
          requestedByUserId: user.id,
          executeAt: this.executeAt(),
        },
      });
      return { request, created: true };
    });
    if (created) {
      const day = request.executeAt.toISOString();
      await this.mail.enqueue(
        { userId: user.id, email: user.email, locale: user.locale },
        'accountDeletion',
        '/app/account',
        (l) => ({ date: formatDate(day, l) }),
      );
    }
    return deletionState(request)!;
  }

  async cancelAccount(userId: string): Promise<void> {
    const { count } = await this.db.deletionRequest.updateMany({
      where: { ...pending, kind: 'account', userId },
      data: { cancelledAt: new Date() },
    });
    if (count === 0) throw new AppError('not_found', 'No deletion is waiting');
  }

  /** Weddings first: an account may be waiting for its own wedding to go. */
  async executeDue(now: Date, signal?: AbortSignal): Promise<void> {
    const due = await this.db.deletionRequest.findMany({
      where: { ...pending, kind: { in: ['wedding', 'account'] }, executeAt: { lte: now } },
      orderBy: [{ executeAt: 'asc' }, { id: 'asc' }],
    });
    due.sort((a, b) => Number(a.kind === 'account') - Number(b.kind === 'account'));
    for (const request of due) {
      if (signal?.aborted) return;
      try {
        if (request.kind === 'wedding') await this.executeWedding(request, now, signal);
        else await this.executeAccount(request, now);
      } catch (error) {
        // Left pending: the next run tries again, and the others must not wait.
        this.logger.error({ err: error, requestId: request.id }, 'Deletion failed');
      }
    }
    await this.sweep(now, signal);
  }

  /** Takes the request; false when it was cancelled or already executed. */
  private async claim(tx: Tx, id: string, now: Date): Promise<boolean> {
    const { count } = await tx.deletionRequest.updateMany({
      where: { ...pending, id },
      data: { executedAt: now },
    });
    return count > 0;
  }

  private async executeWedding(
    request: DeletionRequest,
    now: Date,
    signal?: AbortSignal,
  ): Promise<void> {
    const weddingId = request.weddingId!;
    const cleanup = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      if (!(await this.claim(tx, request.id, now))) return null;
      return eraseWedding(tx, weddingId, {
        at: now,
        requestedByUserId: request.requestedByUserId ?? undefined,
      });
    });
    if (cleanup) await this.cleanup(cleanup, signal);
  }

  private async executeAccount(request: DeletionRequest, now: Date): Promise<void> {
    const userId = request.userId!;
    const user = await this.db.user.findUnique({ where: { id: userId } });
    if (!user) {
      await this.claim(this.db, request.id, now);
      return;
    }
    const blockers = await this.blockers(userId);
    if (blockers.length > 0) return this.refuse(request, user, now);

    const studios = await this.db.studioMember.findMany({
      where: { userId, role: 'owner' },
      select: { studioId: true, studio: { select: { members: { select: { userId: true } } } } },
    });
    for (const { studioId, studio } of studios) {
      if (studio.members.length > 1) continue;
      await this.studios.delete(studioId, userId);
      await this.cleanup({ keys: [], prefixes: [`studios/${studioId}`] });
    }
    await transact(this.db, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      if (await this.claim(tx, request.id, now)) await eraseUser(tx, userId);
    });
  }

  /** Something changed during the waiting days: nothing is deleted and the person is told. */
  private async refuse(request: DeletionRequest, user: User, now: Date): Promise<void> {
    await this.db.deletionRequest.updateMany({
      where: { ...pending, id: request.id },
      data: { cancelledAt: now },
    });
    await this.mail.enqueue(
      { userId: user.id, email: user.email, locale: user.locale },
      'accountDeletionBlocked',
      '/app/account',
      () => ({ date: todayIn('UTC', now) }),
    );
  }

  private async sweep(now: Date, signal?: AbortSignal): Promise<void> {
    const recent = await this.db.deletionRequest.findMany({
      where: {
        kind: { in: ['wedding', 'studio'] },
        executedAt: { gt: new Date(now.getTime() - SWEEP_MS) },
      },
    });
    const prefixes = recent.map(({ kind, weddingId, studioId }) =>
      kind === 'wedding' ? `weddings/${weddingId}` : `studios/${studioId}`,
    );
    await this.cleanup({ keys: [], prefixes }, signal);
  }
}

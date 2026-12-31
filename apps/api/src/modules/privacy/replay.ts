/**
 * Run after a database restore: everything the journal says was deleted is deleted again, and
 * requests made after the backup come back.
 */
import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type Db } from '@wp/db';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import { transact, type Tx } from '../../infra/transaction.js';
import { DeletionService } from './deletion.service.js';
import { DietExports } from './diet-exports.js';
import {
  eraseGuest,
  eraseStudio,
  eraseUser,
  eraseWedding,
  nothing,
  purgeWedding,
  withdrawNote,
  type StorageCleanup,
} from './erase.js';
import { DeletionJournal, mergeJournal, parseJournal, type JournalEntry } from './journal.js';

export interface ReplayResult {
  executed: number;
  restored: number;
}

/** The database has everything the journal asks for; files of deleted people may remain. */
export class StorageUnconfirmed extends Error {
  constructor() {
    super('Storage did not confirm every removal: run the replay again');
  }
}

/**
 * Two requests are still pending for one subject. No legal history leads there, and keeping
 * either one would change what the other asked for: the restore stops before anything is replaced.
 */
export class ReplayConflict extends Error {
  override name = 'ReplayConflict';
  constructor(id: string) {
    super(`Request ${id} is pending beside another one for the same subject`);
  }
}

/** Throws on a journal that a replay could not follow to the letter; returns its length. */
export function checkJournal(text: string): number {
  return parseJournal(text).length;
}

@Injectable()
export class Replay {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly plans: Plans,
    private readonly journal: DeletionJournal,
    private readonly deletions: DeletionService,
    private readonly dietExports: DietExports,
  ) {}

  async run(): Promise<ReplayResult> {
    const entries = mergeJournal(
      await this.journal.read(),
      await this.db.deletionRequest.findMany(),
    );
    const result = { executed: 0, restored: 0 };
    const done = entries
      .filter((e) => e.executedAt)
      .sort((a, b) => a.executedAt!.getTime() - b.executedAt!.getTime());
    let confirmed = true;
    for (const entry of done) {
      const cleanup = await transact(this.db, (tx) => this.apply(tx, entry));
      if (entry.weddingId) await this.dietExports.removeDropped(entry.weddingId);
      if (!(await this.deletions.cleanup(cleanup))) confirmed = false;
      result.executed += 1;
    }
    // Settled requests first: one pending in the dump may be cancelled by now, and only one
    // request per subject may be pending.
    const settled = (e: JournalEntry) => !!(e.executedAt || e.cancelledAt);
    for (const entry of [...entries.filter(settled), ...entries.filter((e) => !settled(e))]) {
      if (await this.restore(entry)) result.restored += 1;
    }
    // By now the database is complete: a journal that cannot be written is the storage's trouble.
    await this.journal.sync().catch(() => {
      confirmed = false;
    });
    // A restore must not look finished while files of deleted people may still be there.
    if (!confirmed) throw new StorageUnconfirmed();
    return result;
  }

  /** Writes the request as the journal knows it; true when the database did not have it. */
  private async restore(entry: JournalEntry): Promise<boolean> {
    const known = await this.db.deletionRequest.findUnique({ where: { id: entry.id } });
    const { id, ...data } = entry;
    try {
      await this.db.deletionRequest.upsert({
        where: { id },
        create: { id, ...data },
        update: data,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ReplayConflict(id);
      throw error;
    }
    return !known;
  }

  private async apply(tx: Tx, entry: JournalEntry): Promise<StorageCleanup> {
    const { kind, weddingId, userId, studioId, guestId } = entry;
    const at = entry.executedAt!;
    if (kind === 'wedding' && weddingId) return eraseWedding(tx, weddingId, 'replay');
    if (kind === 'studio' && studioId) return eraseStudio(tx, this.plans, studioId, at);
    if (kind === 'retention' && weddingId) {
      const exists = await tx.wedding.count({ where: { id: weddingId } });
      return exists ? purgeWedding(tx, weddingId, at, 'replay') : nothing();
    }
    if (kind === 'account' && userId) await eraseUser(tx, userId);
    if (kind === 'day_contact' && weddingId && entry.dayContactId) {
      await tx.dayContact.deleteMany({ where: { id: entry.dayContactId, weddingId } });
    }
    if (kind === 'guest' && weddingId && guestId) {
      return (await eraseGuest(tx, weddingId, guestId, 'replay')) ?? nothing();
    }
    if (kind === 'dietary_withdrawal' && weddingId && guestId) {
      return withdrawNote(tx, weddingId, guestId, at);
    }
    return nothing();
  }
}

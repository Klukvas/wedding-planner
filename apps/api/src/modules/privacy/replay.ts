/**
 * Run after a database restore: everything the journal says was deleted is deleted again, and
 * requests made after the backup come back.
 */
import { Inject, Injectable } from '@nestjs/common';
import { DeletionKind, type Db } from '@wp/db';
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

/** Throws on a journal that a replay could not follow to the letter; returns its length. */
export function checkJournal(text: string): number {
  const time = (value: Date | null) => value !== null && !Number.isNaN(value.getTime());
  const entries = parseJournal(text);
  for (const [index, entry] of entries.entries()) {
    const sound =
      typeof entry.id === 'string' &&
      Object.hasOwn(DeletionKind, entry.kind) &&
      time(entry.requestedAt) &&
      time(entry.executeAt) &&
      [entry.cancelledAt, entry.executedAt].every((at) => at === null || time(at));
    if (!sound) throw new Error(`Entry ${index + 1} of the journal is damaged`);
  }
  return entries.length;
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
      .filter((e) => e.executedAt && !e.cancelledAt)
      .sort((a, b) => a.executedAt!.getTime() - b.executedAt!.getTime());
    let confirmed = true;
    for (const entry of done) {
      const cleanup = await transact(this.db, (tx) => this.apply(tx, entry));
      if (entry.weddingId) await this.dietExports.removeDropped(entry.weddingId);
      if (!(await this.deletions.cleanup(cleanup))) confirmed = false;
      result.executed += 1;
    }
    for (const entry of entries) {
      const known = await this.db.deletionRequest.findUnique({ where: { id: entry.id } });
      const { id, ...data } = entry;
      await this.db.deletionRequest.upsert({
        where: { id },
        create: { id, ...data },
        update: data,
      });
      if (!known) result.restored += 1;
    }
    // By now the database is complete: a journal that cannot be written is the storage's trouble.
    await this.journal.sync().catch(() => {
      confirmed = false;
    });
    // A restore must not look finished while files of deleted people may still be there.
    if (!confirmed) throw new StorageUnconfirmed();
    return result;
  }

  private async apply(tx: Tx, entry: JournalEntry): Promise<StorageCleanup> {
    const { kind, weddingId, userId, studioId, guestId } = entry;
    const at = entry.executedAt!;
    if (kind === 'wedding' && weddingId) return eraseWedding(tx, weddingId);
    if (kind === 'studio' && studioId) return eraseStudio(tx, this.plans, studioId, at);
    if (kind === 'retention' && weddingId) {
      const exists = await tx.wedding.count({ where: { id: weddingId } });
      return exists ? purgeWedding(tx, weddingId, at) : nothing();
    }
    if (kind === 'account' && userId) await eraseUser(tx, userId);
    if (kind === 'guest' && weddingId && guestId) {
      return (await eraseGuest(tx, weddingId, guestId)) ?? nothing();
    }
    if (kind === 'dietary_withdrawal' && weddingId && guestId) {
      return withdrawNote(tx, weddingId, guestId, at);
    }
    return nothing();
  }
}

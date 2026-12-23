/**
 * A copy of the deletion journal outside the database (D30): restoring a backup brings deleted
 * data back, and the copy says what to delete again. It holds ids and times, nothing else.
 * While the application runs only the worker's scheduled scan writes it: a single writer.
 */
import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import type { Db, DeletionKind, DeletionRequest } from '@wp/db';
import { DB } from '../../infra/tokens.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';

export const JOURNAL_KEY = 'journal/deletions.jsonl';
const DATES = ['requestedAt', 'executeAt', 'cancelledAt', 'executedAt'] as const;

export type JournalEntry = Omit<DeletionRequest, 'kind'> & { kind: DeletionKind };

export function parseJournal(text: string): JournalEntry[] {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const entry = JSON.parse(line) as Record<string, unknown>;
      for (const key of DATES) entry[key] = entry[key] ? new Date(entry[key] as string) : null;
      return entry as unknown as JournalEntry;
    });
}

/** By id; what happened wins over what was merely pending, and nothing is ever dropped. */
export function mergeJournal(
  older: readonly JournalEntry[],
  newer: readonly JournalEntry[],
): JournalEntry[] {
  const all = new Map(older.map((entry) => [entry.id, entry]));
  for (const entry of newer) {
    const known = all.get(entry.id);
    all.set(entry.id, {
      ...entry,
      executedAt: entry.executedAt ?? known?.executedAt ?? null,
      cancelledAt: entry.cancelledAt ?? known?.cancelledAt ?? null,
    });
  }
  return [...all.values()].sort(
    (a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.id.localeCompare(b.id),
  );
}

@Injectable()
export class DeletionJournal {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageProvider,
  ) {}

  async read(): Promise<JournalEntry[]> {
    try {
      return parseJournal((await this.storage.get(JOURNAL_KEY)).toString('utf8'));
    } catch (error) {
      if (error instanceof AppError && error.code === 'not_found') return [];
      throw error;
    }
  }

  async sync(): Promise<void> {
    await this.merge(await this.db.deletionRequest.findMany());
  }

  /** Adds entries to the stored copy; never removes one. */
  async merge(entries: readonly JournalEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const stored = await this.read();
    const lines = (list: readonly JournalEntry[]) =>
      list.map((entry) => `${JSON.stringify(entry)}\n`).join('');
    const next = lines(mergeJournal(stored, entries));
    if (next !== lines(stored)) {
      await this.storage.put(JOURNAL_KEY, Buffer.from(next, 'utf8'), 'application/x-ndjson');
    }
  }
}

/**
 * A copy of the deletion journal outside the database (D30): restoring a backup brings deleted
 * data back, and the copy says what to delete again. It holds ids and times, nothing else.
 * While the application runs only the worker's scheduled scan writes it: a single writer.
 */
import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import { DeletionKind, Prisma, type Db, type DeletionRequest } from '@wp/db';
import { z } from 'zod';
import { DB } from '../../infra/tokens.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';

export const JOURNAL_KEY = 'journal/deletions.jsonl';
const contactId = z.uuid().lowercase();
const DATES = ['requestedAt', 'executeAt', 'cancelledAt', 'executedAt'] as const;

export type JournalEntry = Omit<DeletionRequest, 'kind'> & { kind: DeletionKind };

function validate(entry: JournalEntry, index: number): void {
  const time = (value: Date | null) => value instanceof Date && Number.isFinite(value.getTime());
  const id = (value: string | null) => typeof value === 'string' && value.trim().length > 0;
  if (
    !id(entry.id) ||
    !Object.hasOwn(DeletionKind, entry.kind) ||
    !time(entry.requestedAt) ||
    !time(entry.executeAt) ||
    ![entry.cancelledAt, entry.executedAt].every((at) => at === null || time(at)) ||
    (entry.kind === 'day_contact' &&
      (Object.keys(entry).some(
        (key) => !Object.hasOwn(Prisma.DeletionRequestScalarFieldEnum, key),
      ) ||
        !id(entry.weddingId) ||
        !contactId.safeParse(entry.dayContactId).success ||
        !time(entry.executedAt) ||
        entry.cancelledAt !== null))
  ) {
    throw new Error(`Entry ${index + 1} of the journal is damaged`);
  }
}

export function parseJournal(text: string): JournalEntry[] {
  return text
    .split('\n')
    .filter(Boolean)
    .map((line, index) => {
      const entry = JSON.parse(line) as Record<string, unknown>;
      for (const key of DATES) {
        const value = entry[key];
        if (value != null && typeof value !== 'string') {
          throw new Error(`Entry ${index + 1} of the journal is damaged`);
        }
        entry[key] = value == null ? null : new Date(value);
      }
      entry.dayContactId ??= null;
      const parsed = entry as unknown as JournalEntry;
      validate(parsed, index);
      return parsed;
    });
}

/** By id; what happened wins over what was merely pending, and nothing is ever dropped. */
export function mergeJournal(
  older: readonly JournalEntry[],
  newer: readonly JournalEntry[],
): JournalEntry[] {
  older.forEach(validate);
  newer.forEach(validate);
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

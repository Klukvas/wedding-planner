/**
 * A copy of the deletion journal outside the database (D30): restoring a backup brings deleted
 * data back, and the copy says what to delete again. It holds ids and times, nothing else.
 * The scheduled scan, the backup export, the import and the replay all write it, so every write
 * replaces only the version it read: a writer that came second reads and merges again.
 */
import { Inject, Injectable } from '@nestjs/common';
import { DeletionKind, Prisma, type Db, type DeletionRequest } from '@wp/db';
import { z } from 'zod';
import { DB } from '../../infra/tokens.js';
import { STORAGE, StorageConflict, type StorageProvider } from '../../providers/storage/storage.js';

export const JOURNAL_KEY = 'journal/deletions.jsonl';
const contactId = z.uuid().lowercase();
const DATES = ['requestedAt', 'executeAt', 'cancelledAt', 'executedAt'] as const;

// Each retry follows a write by someone else; there are two writers at most in practice.
const ATTEMPTS = 5;

export type JournalEntry = Omit<DeletionRequest, 'kind'> & { kind: DeletionKind };

/** Other writers kept changing the stored journal: nothing was written. */
export class JournalConflict extends Error {
  override name = 'JournalConflict';
}

export interface JournalExport {
  /** The stored journal and the database together, whether or not storing them succeeded. */
  entries: JournalEntry[];
  /** The name of the error that kept the stored copy behind, if one did. */
  failure?: string;
}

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

/**
 * By id; what happened wins over what was merely pending, and nothing is ever dropped. Only a
 * pending request can be executed, so a request known as both was executed: it stays erased.
 */
export function mergeJournal(
  older: readonly JournalEntry[],
  newer: readonly JournalEntry[],
): JournalEntry[] {
  older.forEach(validate);
  newer.forEach(validate);
  const all = new Map<string, JournalEntry>();
  for (const entry of [...older, ...newer]) {
    const known = all.get(entry.id);
    const executedAt = entry.executedAt ?? known?.executedAt ?? null;
    all.set(entry.id, {
      ...entry,
      executedAt,
      cancelledAt: executedAt ? null : (entry.cancelledAt ?? known?.cancelledAt ?? null),
    });
  }
  return [...all.values()].sort(
    (a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.id.localeCompare(b.id),
  );
}

const lines = (list: readonly JournalEntry[]) =>
  list.map((entry) => `${JSON.stringify(entry)}\n`).join('');

@Injectable()
export class DeletionJournal {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageProvider,
  ) {}

  /** Throws unless the stored copy was read whole or proven absent. */
  async read(): Promise<JournalEntry[]> {
    return (await this.load()).entries;
  }

  async sync(): Promise<void> {
    await this.merge(await this.db.deletionRequest.findMany());
  }

  /** Adds entries to the stored copy; never removes one. */
  async merge(entries: readonly JournalEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const { failure } = await this.store(entries);
    if (failure) throw failure;
  }

  /**
   * For backups: the stored copy brought up to date from the database. A database or a store
   * that fails is reported, and what could be gathered is still returned; a read that fails
   * throws.
   */
  async export(): Promise<JournalExport> {
    let rows;
    try {
      rows = await this.db.deletionRequest.findMany();
    } catch (error) {
      return { entries: await this.read(), failure: (error as Error).name };
    }
    const { union, failure } = await this.store(rows);
    return failure ? { entries: union, failure: failure.name } : { entries: union };
  }

  private async load() {
    const stored = await this.storage.readVersioned(JOURNAL_KEY);
    return stored
      ? { entries: parseJournal(stored.data.toString('utf8')), version: stored.version }
      : { entries: [], version: null };
  }

  /** Read failures throw; a write that fails is returned with the union it tried to store. */
  private async store(entries: readonly JournalEntry[]) {
    let union: JournalEntry[] = [];
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const stored = await this.load();
      union = mergeJournal(stored.entries, entries);
      const next = lines(union);
      if (next === lines(stored.entries)) return { union };
      try {
        await this.storage.putIfVersion(
          JOURNAL_KEY,
          Buffer.from(next, 'utf8'),
          'application/x-ndjson',
          stored.version,
        );
        return { union };
      } catch (error) {
        if (!(error instanceof StorageConflict)) return { union, failure: error as Error };
      }
    }
    return {
      union,
      failure: new JournalConflict('The journal kept changing while it was written'),
    };
  }
}

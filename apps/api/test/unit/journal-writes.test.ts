/** The deletion journal keeps every request, whatever the order in which its writers land. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { AppError } from '@wp/core/errors';
import { Prisma, type Db } from '@wp/db';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DeletionJournal,
  JOURNAL_KEY,
  mergeJournal,
  parseJournal,
  type JournalEntry,
} from '../../src/modules/privacy/journal.js';
import { FsStorage } from '../../src/providers/storage/fs.js';
import {
  StorageConflict,
  type StorageProvider,
  type Versioned,
} from '../../src/providers/storage/storage.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const at = (day: number) => new Date(Date.UTC(2030, 0, day));

/** Shaped like a database row, in the order of its columns. */
const request = (id: string, change: Partial<JournalEntry> = {}): JournalEntry => ({
  id,
  kind: 'wedding',
  userId: null,
  weddingId: `w-${id}`,
  studioId: null,
  guestId: null,
  dayContactId: null,
  requestedByUserId: null,
  requestedAt: at(1),
  executeAt: at(31),
  cancelledAt: null,
  executedAt: null,
  ...change,
});

const database = (rows: () => JournalEntry[]) =>
  ({ deletionRequest: { findMany: async () => [...rows()] } }) as unknown as Db;

const ids = (entries: readonly JournalEntry[]) => entries.map((entry) => entry.id).sort();

async function until(done: () => boolean) {
  for (let turn = 0; !done(); turn++) {
    if (turn > 10_000) throw new Error('never happened');
    await tick();
  }
}

/** One versioned object in memory; a test decides when each write lands. */
class Memory implements StorageProvider {
  data: Buffer | null = null;
  version = 0;
  reads = 0;
  writes = 0;
  before?: (write: number) => Promise<void>;
  after?: (write: number) => Promise<void>;

  private current() {
    return this.data ? String(this.version) : null;
  }

  private async land(data: Buffer, version?: string | null) {
    const write = ++this.writes;
    await this.before?.(write);
    if (version !== undefined && version !== this.current()) throw new StorageConflict();
    this.data = data;
    this.version += 1;
    await this.after?.(write);
  }

  async readVersioned(): Promise<Versioned | null> {
    this.reads += 1;
    return this.data && { data: this.data, version: String(this.version) };
  }
  putIfVersion(_key: string, data: Buffer, _type: string, version: string | null) {
    return this.land(data, version);
  }
  async get() {
    this.reads += 1;
    if (!this.data) throw new AppError('not_found');
    return this.data;
  }
  put(_key: string, data: Buffer) {
    return this.land(data);
  }
  async exists() {
    return !!this.data;
  }
  async delete() {
    this.data = null;
  }
  async deletePrefix() {
    this.data = null;
  }
  async list() {
    return this.data ? [JOURNAL_KEY] : [];
  }
  stored() {
    return this.data ? parseJournal(this.data.toString()) : [];
  }
}

describe('writers of the journal', () => {
  it('export every request of the database even when an older write lands after theirs', async () => {
    const store = new Memory();
    const rows = [request('a')];
    const journal = new DeletionJournal(
      database(() => rows),
      store,
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    store.before = async (write) => {
      if (write === 1) await held;
    };
    const scan = journal.sync().catch(() => {});
    await until(() => store.writes === 1);
    rows.push(request('b', { requestedAt: at(2) }));
    // The scan's slow write lands right after the export stored its own.
    store.after = async (write) => {
      if (write !== 2) return;
      release();
      await scan;
    };
    const exported = await journal.export();
    expect(ids(exported.entries)).toEqual(['a', 'b']);
    expect(exported.failure).toBeUndefined();
    expect(ids(store.stored())).toEqual(['a', 'b']);
  });

  it('keep both entries when two of them read the same version', async () => {
    const store = new Memory();
    const journal = new DeletionJournal(
      database(() => []),
      store,
    );
    store.before = () => until(() => store.reads >= 2);
    await Promise.all([journal.merge([request('a')]), journal.merge([request('b')])]);
    expect(ids(store.stored())).toEqual(['a', 'b']);
  });

  it('keep every entry when processes share the file storage', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wp-journal-'));
    dirs.push(root);
    const names = ['a', 'b', 'c'];
    const writers = names.map(
      () =>
        new DeletionJournal(
          database(() => []),
          new FsStorage(root),
        ),
    );
    await Promise.all(writers.map((journal, index) => journal.merge([request(names[index]!)])));
    const stored = await readFile(join(root, JOURNAL_KEY), 'utf8');
    expect(ids(parseJournal(stored))).toEqual(names);
  });

  it('give up loudly when every attempt meets a newer version', async () => {
    const store = new Memory();
    store.data = Buffer.from(`${JSON.stringify(request('a'))}\n`);
    store.before = async () => {
      store.version += 1;
    };
    const journal = new DeletionJournal(
      database(() => [request('b')]),
      store,
    );
    await expect(journal.merge([request('b')])).rejects.toMatchObject({ name: 'JournalConflict' });
    const exported = await journal.export();
    expect(exported.failure).toBe('JournalConflict');
    expect(ids(exported.entries)).toEqual(['a', 'b']);
    expect(ids(store.stored())).toEqual(['a']);
  });
});

describe('the export', () => {
  it('stores and prints nothing on a first installation', async () => {
    const store = new Memory();
    const journal = new DeletionJournal(
      database(() => []),
      store,
    );
    expect(await journal.export()).toEqual({ entries: [] });
    expect(store.writes).toBe(0);
  });

  it('returns the stored journal and the failure when the database does not answer', async () => {
    const store = new Memory();
    store.data = Buffer.from(`${JSON.stringify(request('a'))}\n`);
    const down = Object.assign(new Error('down'), { name: 'PrismaClientInitializationError' });
    const journal = new DeletionJournal(
      {
        deletionRequest: {
          findMany: async () => {
            throw down;
          },
        },
      } as unknown as Db,
      store,
    );
    expect(await journal.export()).toEqual({
      entries: [request('a')],
      failure: 'PrismaClientInitializationError',
    });
    expect(store.writes).toBe(0);
  });

  it('fails when the stored journal cannot be read', async () => {
    const store = new Memory();
    store.readVersioned = async () => {
      throw new Error('Storage gave an incomplete answer');
    };
    const journal = new DeletionJournal(
      database(() => [request('a')]),
      store,
    );
    await expect(journal.export()).rejects.toThrow('incomplete');
    expect(store.writes).toBe(0);
  });

  it('writes the lines an older release reads, the same as the rows themselves', async () => {
    const store = new Memory();
    const contact = request('c', {
      kind: 'day_contact',
      dayContactId: '018f13c1-6db4-7aae-8765-00b1e997a813',
      requestedAt: at(3),
      executedAt: at(3),
    });
    const rows = [request('a'), request('b', { requestedAt: at(2), executedAt: at(31) }), contact];
    // Written before day contacts existed: no dayContactId at all.
    const { dayContactId: _, ...old } = request('o', { requestedAt: at(0), cancelledAt: at(5) });
    store.data = Buffer.from(`${JSON.stringify(old)}\n`);
    const journal = new DeletionJournal(
      database(() => rows),
      store,
    );
    const { entries, failure } = await journal.export();
    expect(failure).toBeUndefined();
    expect(ids(entries)).toEqual(['a', 'b', 'c', 'o']);
    const lines = store.data.toString().split('\n').filter(Boolean);
    expect(lines.slice(1)).toEqual(rows.map((row) => JSON.stringify(row)));
    for (const line of lines) {
      for (const key of Object.keys(JSON.parse(line) as object)) {
        expect(Prisma.DeletionRequestScalarFieldEnum).toHaveProperty(key);
      }
    }
  });
});

describe('the outcome of a request', () => {
  const cancelled = request('a', { cancelledAt: at(10) });
  const executed = request('a', { executedAt: at(31) });

  it.each([
    ['executed, then cancelled', [executed], [cancelled]],
    ['cancelled, then executed', [cancelled], [executed]],
    ['both in one copy', [], [{ ...executed, cancelledAt: at(10) }]],
  ])('stays executed when known as %s', (_case, older, newer) => {
    expect(mergeJournal(older, newer)).toEqual([executed]);
  });
});

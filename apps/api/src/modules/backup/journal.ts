import { isUtf8 } from 'node:buffer';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual, toUSVString } from 'node:util';
import { AppError } from '@wp/core/errors';
import { DeletionKind, Prisma, type Db } from '@wp/db';
import { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import type { StorageProvider } from '../../providers/storage/storage.js';
import { JOURNAL_KEY, mergeJournal, parseJournal, type JournalEntry } from '../privacy/journal.js';
import {
  Codec,
  InvalidList,
  MAX_JOURNAL_BYTES,
  MAX_LIST_BYTES,
  digest,
  stamp,
  verify,
  verifyJournal,
  type Facts,
  type Manifest,
} from './format.js';
import type { input } from './input.js';

type Rows = Map<string, string>;

const targets = {
  wedding: ['weddingId'],
  retention: ['weddingId'],
  studio: ['studioId'],
  account: ['userId'],
  guest: ['weddingId', 'guestId'],
  dietary_withdrawal: ['weddingId', 'guestId'],
  day_contact: ['weddingId', 'dayContactId'],
} as const satisfies Record<JournalEntry['kind'], readonly (keyof JournalEntry)[]>;

export class NewerJournal extends InvalidList {
  constructor(source = '') {
    super(
      'Unknown journal field or kind, possibly from a newer release' +
        (source ? ' in journal-' + stamp.parse(source) + '.jsonl' : ''),
    );
  }
}

export class DamagedList extends InvalidList {
  constructor(id: string, encrypted: boolean) {
    super('Invalid files-' + stamp.parse(id) + '.list' + (encrypted ? '.enc' : ''));
  }
}

export class DamagedJournal extends InvalidList {
  constructor(readonly stamp: string) {
    super('Download journal-' + stamp + '.jsonl again');
  }
}

function invalidJournal(name: string) {
  return name ? new DamagedJournal(name) : new InvalidList();
}

const date = z.iso.datetime({ offset: true });
const dates = new Set(['requestedAt', 'executeAt', 'cancelledAt', 'executedAt']);

// Check the wire values before the privacy reader fills in missing nullable fields.
// In particular, journals written before day contacts lack dayContactId.
function request(line: string, raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const [field, value] of Object.entries(raw)) {
    if (!Object.hasOwn(Prisma.DeletionRequestScalarFieldEnum, field)) throw new NewerJournal();
    if (value === null) continue;
    if (typeof value !== 'string' || value.includes('\0') || value !== toUSVString(value))
      throw new InvalidList();
    if (field === 'kind' && !Object.hasOwn(DeletionKind, value)) throw new NewerJournal();
    if (dates.has(field) && !date.safeParse(value).success) throw new InvalidList();
  }
  // An incomplete JSON object can still be valid JSON. Keep scanning an optional
  // snapshot for complete requests on either side of that line.
  if (!Object.hasOwn(raw, 'kind') || !Object.hasOwn(raw, 'id')) return;
  const entry = parseJournal(line)[0]!;
  for (const field of targets[entry.kind]) {
    const id = entry[field];
    if (typeof id !== 'string' || !id.trim()) throw new InvalidList();
  }
  if (!entry.executedAt && entry.kind !== 'account' && entry.kind !== 'wedding')
    throw new InvalidList();
  if (entry.executedAt && entry.cancelledAt) throw new InvalidList();
  return entry;
}

function* parse(
  data: Buffer,
  rows: Rows,
  name: string,
  damaged?: () => void,
  required?: Set<string>,
) {
  for (let at = 0; at < data.length;) {
    const lf = data.indexOf(10, at);
    const bytes = data.subarray(at, lf < 0 ? data.length : lf);
    at += bytes.length + 1;
    if (!bytes.length) continue;
    if (!isUtf8(bytes)) {
      if (!damaged) throw invalidJournal(name);
      damaged();
      continue;
    }
    const line = bytes.toString('utf8');
    let entry: JournalEntry | undefined;
    try {
      const raw: unknown = JSON.parse(line);
      // Identical lines have already passed every check, including target and outcome.
      if (raw && typeof raw === 'object' && 'id' in raw && typeof raw.id === 'string') {
        if (rows.get(raw.id) === line) {
          required?.delete(raw.id);
          continue;
        }
      }
      entry = request(line, raw);
    } catch (error) {
      if (error instanceof NewerJournal) throw new NewerJournal(name);
      if (!damaged || !(error instanceof SyntaxError)) {
        if (name) throw new DamagedJournal(name);
        throw error;
      }
    }
    if (entry) yield { entry, line };
    else if (damaged) damaged();
    else throw invalidJournal(name);
  }
}

// Keep the exact winning line per request. Holding every cumulative journal until import
// would multiply replay memory by the number of backups.
function read(line: string) {
  return parseJournal(line)[0]!;
}

async function checkBatch(db: Db, entries: JournalEntry[]) {
  const rows = await db.deletionRequest.findMany({
    where: { id: { in: entries.map((e) => e.id) } },
    select: {
      id: true,
      kind: true,
      weddingId: true,
      studioId: true,
      userId: true,
      guestId: true,
      // A fallback file worker can be newer than the release that migrated the copy.
      dayContactId: entries.some((e) => e.kind === 'day_contact'),
      executedAt: true,
      cancelledAt: true,
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const entry of entries) {
    const row = byId.get(entry.id);
    // Replay keeps an executed outcome over a cancelled one and erases the subject, so a
    // cancellation the database does not show means damaged data and stops the restore.
    // Only the kind's target fields identify the subject. Older lines can omit other fields.
    if (
      !row ||
      row.kind !== entry.kind ||
      targets[entry.kind].some((field) => row[field] !== entry[field]) ||
      (row.executedAt && row.cancelledAt) ||
      (entry.executedAt && row.executedAt?.getTime() !== entry.executedAt.getTime()) ||
      (entry.cancelledAt && !row.cancelledAt)
    )
      throw new InvalidList();
  }

  // Check the resulting subjects too, including requests already settled in the dump.
  const done = (kind: DeletionKind) => rows.filter((row) => row.kind === kind && row.executedAt);
  const weddings = done('wedding').map((e) => e.weddingId!);
  const studios = done('studio').map((e) => e.studioId!);
  const users = done('account').map((e) => e.userId!);
  const guests = done('guest').map((e) => ({ weddingId: e.weddingId!, id: e.guestId! }));
  const contacts = done('day_contact').map((e) => ({
    weddingId: e.weddingId!,
    id: e.dayContactId!,
  }));
  const retention = done('retention').map((e) => ({
    id: e.weddingId!,
    OR: [{ purgedAt: null }, { purgedAt: { lt: e.executedAt! } }],
  }));
  // Consent given after withdrawal is independent of the earlier note.
  const withdrawals = done('dietary_withdrawal').map((e) => ({
    guestId: e.guestId!,
    consentAt: { lte: e.executedAt! },
  }));
  if (
    (weddings.length && (await db.wedding.count({ where: { id: { in: weddings } } }))) ||
    (studios.length && (await db.studio.count({ where: { id: { in: studios } } }))) ||
    (users.length && (await db.user.count({ where: { id: { in: users } } }))) ||
    (guests.length && (await db.guest.count({ where: { OR: guests } }))) ||
    (contacts.length && (await db.dayContact.count({ where: { OR: contacts } }))) ||
    (retention.length && (await db.wedding.count({ where: { OR: retention } }))) ||
    (withdrawals.length &&
      (await db.dietaryNote.count({ where: { text: { not: null }, OR: withdrawals } })))
  )
    throw new InvalidList();
}

/** Compare the import input with the restored database, independently of storage. */
export async function verifyReplay(db: Db, data: Buffer) {
  const batch: JournalEntry[] = [];
  let verified = 0;
  for (const { entry } of parse(data, new Map(), '')) {
    batch.push(entry);
    if (batch.length === 500) {
      await checkBatch(db, batch);
      verified += batch.length;
      batch.length = 0;
    }
  }
  if (batch.length) await checkBatch(db, batch);
  return verified + batch.length;
}

// A pending request can already have an outcome in another snapshot.
function covers(found: JournalEntry, required: JournalEntry) {
  return isDeepStrictEqual(
    found,
    required.executedAt || required.cancelledAt
      ? required
      : { ...required, executedAt: found.executedAt, cancelledAt: found.cancelledAt },
  );
}

function add(rows: Rows, data: Buffer, name: string, selected = false) {
  // The selection must account for each known outcome, even if it contains duplicate ids.
  const required = selected ? new Set(rows.keys()) : undefined;
  for (const { entry, line } of parse(data, rows, name, undefined, required)) {
    const previous = rows.get(entry.id);
    const known = previous && read(previous);
    if (known) {
      // Only the outcome can change. Never let a repeated id redirect an erasure.
      const { executedAt, cancelledAt } = known;
      if (!isDeepStrictEqual(known, { ...entry, executedAt, cancelledAt }))
        throw invalidJournal(name);
      // The merge settles a request known as both in favour of erasure. Between backup files
      // that is a contradiction no history explains, so it is refused before merging.
      if ((executedAt && entry.cancelledAt) || (cancelledAt && entry.executedAt))
        throw invalidJournal(name);
      const [merged] = mergeJournal([known], [entry]);
      if (executedAt || cancelledAt) {
        if (!isDeepStrictEqual(known, merged)) throw invalidJournal(name);
        if (entry.executedAt || entry.cancelledAt) required?.delete(entry.id);
        continue;
      }
    }
    required?.delete(entry.id);
    rows.set(entry.id, line);
  }
  if (required?.size) throw invalidJournal(name);
}

/**
 * For pruning: whether each older journal or pre-export copy holds something the newest kept
 * journal does not. A copy that cannot be read whole counts as not held: only the newest one
 * may fail the command.
 */
export async function uncovered(reader: Awaited<ReturnType<typeof input>>, count: number) {
  if (reader.codec.overhead) throw new InvalidList();
  const rows: Rows = new Map();
  add(rows, await reader.frame(), '');
  const result: boolean[] = [];
  for (let index = 0; index < count; index++) {
    const data = await reader.frame();
    let missing = false;
    try {
      const damaged = () => {
        missing = true;
      };
      for (const { entry } of parse(data, rows, '', damaged)) {
        const line = rows.get(entry.id);
        if (!line || !covers(read(line), entry)) missing = true;
      }
    } catch {
      missing = true;
    }
    result.push(missing);
  }
  await reader.end();
  return result;
}

async function readLive(config: AppConfig['storage'], source: StorageProvider, limit: number) {
  let size: number | undefined;
  if (config.driver === 'fs') {
    try {
      if (!(await lstat(join(config.dir, 'journal'))).isDirectory()) throw new Error();
      const file = await lstat(join(config.dir, JOURNAL_KEY));
      if (!file.isFile() || file.size > limit) throw new Error();
      size = file.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Buffer.alloc(0);
      throw error;
    }
  }
  const data = await source.get(JOURNAL_KEY).catch((error: unknown) => {
    if (size === undefined && error instanceof AppError && error.code === 'not_found')
      return Buffer.alloc(0);
    throw error;
  });
  if (data.length > limit || (size !== undefined && data.length !== size)) throw new InvalidList();
  return data;
}

export async function liveSnapshot(
  config: AppConfig['storage'],
  source: StorageProvider,
  backup: boolean,
) {
  const stored = await readLive(config, source, backup ? MAX_LIST_BYTES : MAX_JOURNAL_BYTES);
  add(new Map(), stored, '');
  return stored;
}

// The running release owns sync. Compare its export with storage without querying its database.
export async function checkLiveJournal(
  config: AppConfig['storage'],
  source: StorageProvider,
  exported: Buffer,
  before?: Buffer,
) {
  const rows: Rows = new Map();
  add(rows, await readLive(config, source, MAX_LIST_BYTES), '');
  // The exporter stores what it prints before printing it, or reports that it could not.
  if (!rows.size && exported.length) throw new InvalidList();
  add(rows, exported, '', true);
  if (before) {
    for (const { entry } of parse(before, rows, '')) {
      const line = rows.get(entry.id);
      if (!line || !covers(read(line), entry)) {
        // Publish only a consistent union. A conflicting target or outcome still fails the join.
        add(rows, before, '');
        return rows;
      }
    }
  }
}

/**
 * The dump pair comes first. A stamp consumes key, list and journal frames. A single
 * journal is optional (? followed by its stamp), required (+), or the unverified
 * selection (- with its stamp when available). Only later optional snapshots can follow it.
 */
export async function joinJournals(
  reader: Awaited<ReturnType<typeof input>>,
  ids: string[],
  dump: Facts | undefined,
  checkCopies: (list: Manifest, codec: Codec) => Promise<void>,
  skipped: (source: string) => void = () => {},
) {
  if (!ids.length) throw new InvalidList();
  const rows: Rows = new Map();
  const evidence = new Map<string, { line: string; stamp: string }>();
  for (const [index, id] of ids.entries()) {
    if (id.startsWith('?')) {
      if (index === 0 && dump) throw new InvalidList();
      const name = id === '?' ? '' : stamp.parse(id.slice(1));
      let damaged = false;
      const data = await reader.journal(name ? 'journal-' + name + '.jsonl' : 'deletion journal');
      // Validate before changing the union. Even the last line can be damaged.
      const scan = parse(data, rows, name, () => {
        damaged = true;
      });
      while (!damaged && !scan.next().done) {
        // Discard each request. Rescan the same frame once we know how to use it.
      }
      if (!damaged) add(rows, data, name);
      else {
        skipped(name);
        // Keep the strongest evidence required for each readable request.
        for (const { entry, line } of parse(data, rows, name, () => {})) {
          const known = evidence.get(entry.id);
          if (known) {
            const previous = read(known.line);
            if (covers(previous, entry)) continue;
            if (!covers(entry, previous)) throw new DamagedJournal(name);
          }
          evidence.set(entry.id, { line, stamp: name });
        }
      }
      continue;
    }
    if (id.startsWith('-') || id === '+') {
      if (index === 0 && dump) throw new InvalidList();
      const selected =
        id.startsWith('-') && ids.slice(index + 1).every((next) => next.startsWith('?'));
      const source = id.length > 1 ? stamp.parse(id.slice(1)) : '';
      const name =
        id !== '+' ? 'selected journal' : index ? 'live journal/deletions.jsonl' : 'joined journal';
      add(rows, await reader.journal(name), source, selected);
      continue;
    }
    const codec = new Codec(await reader.frame(1024 ** 2));
    let list;
    try {
      list = codec.decode(await reader.frame());
      if (list.kind !== 'manifest' || list.stamp !== id) throw new InvalidList();
    } catch (error) {
      if (error instanceof InvalidList) throw new DamagedList(id, !!codec.overhead);
      throw error;
    }
    const data = await reader.journal('journal-' + stamp.parse(id) + '.jsonl');
    if (index === 0 && dump) {
      await checkCopies(verify(list, id, dump, id, digest(data)), codec);
    } else verifyJournal(list, id, digest(data));
    add(rows, data, id);
  }
  await reader.end();
  for (const [key, required] of evidence) {
    const found = rows.get(key);
    if (!found || !covers(read(found), read(required.line)))
      throw new DamagedJournal(required.stamp);
  }
  return rows;
}

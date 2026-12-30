import { isUtf8 } from 'node:buffer';
import { isDeepStrictEqual, toUSVString } from 'node:util';
import { DeletionKind, Prisma } from '@wp/db';
import { z } from 'zod';
import { mergeJournal, parseJournal, type JournalEntry } from '../privacy/journal.js';
import {
  Codec,
  InvalidList,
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
  constructor() {
    super('Unknown journal field or kind, possibly from a newer release');
  }
}

export class DamagedJournal extends InvalidList {
  constructor(readonly stamp: string) {
    super('Download journal-' + stamp + '.jsonl again');
  }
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

function* parse(data: Buffer, rows: Rows, damaged?: () => void, required?: Set<string>) {
  for (let at = 0; at < data.length;) {
    const lf = data.indexOf(10, at);
    const bytes = data.subarray(at, lf < 0 ? data.length : lf);
    at += bytes.length + 1;
    if (!bytes.length) continue;
    if (!isUtf8(bytes)) {
      if (!damaged) throw new InvalidList();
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
      if (!damaged || !(error instanceof SyntaxError)) throw error;
    }
    if (entry) yield { entry, line };
    else if (damaged) damaged();
    else throw new InvalidList();
  }
}

// Keep the exact winning line per request. Holding every cumulative journal until import
// would multiply replay memory by the number of backups.
function read(line: string) {
  return parseJournal(line)[0]!;
}

function add(rows: Rows, data: Buffer, selected = false) {
  // The selection must account for each known outcome, even if it contains duplicate ids.
  const required = selected ? new Set(rows.keys()) : undefined;
  for (const { entry, line } of parse(data, rows, undefined, required)) {
    const previous = rows.get(entry.id);
    const known = previous && read(previous);
    if (known) {
      // Only the outcome can change. Never let a repeated id redirect an erasure.
      const { executedAt, cancelledAt } = known;
      if (!isDeepStrictEqual(known, { ...entry, executedAt, cancelledAt })) throw new InvalidList();
      const [merged] = mergeJournal([known], [entry]);
      if (merged!.executedAt && merged!.cancelledAt) throw new InvalidList();
      if (executedAt || cancelledAt) {
        if (!isDeepStrictEqual(known, merged)) throw new InvalidList();
        if (entry.executedAt || entry.cancelledAt) required?.delete(entry.id);
        continue;
      }
    }
    required?.delete(entry.id);
    rows.set(entry.id, line);
  }
  if (required?.size) throw new InvalidList();
}

/**
 * The dump pair comes first. A stamp consumes key, list and journal frames. A single
 * journal is optional (? followed by its stamp), required (+), or the unverified
 * selection (-). Only later optional snapshots can follow the selection.
 */
export async function joinJournals(
  reader: Awaited<ReturnType<typeof input>>,
  ids: string[],
  dump: Facts | undefined,
  checkCopies: (list: Manifest, codec: Codec) => Promise<void>,
  skipped: () => void = () => {},
) {
  if (!ids.length) throw new InvalidList();
  const rows: Rows = new Map();
  const executions = new Map<string, { line: string; stamp: string }>();
  for (const [index, id] of ids.entries()) {
    if (id.startsWith('?')) {
      if (index === 0 && dump) throw new InvalidList();
      const name = id === '?' ? '' : stamp.parse(id.slice(1));
      let damaged = false;
      const data = await reader.journal(name ? 'journal-' + name + '.jsonl' : 'deletion journal');
      // Validate before changing the union. Even the last line can be damaged.
      const scan = parse(data, rows, () => {
        damaged = true;
      });
      while (!damaged && !scan.next().done) {
        // Discard each request. Rescan the same frame once we know how to use it.
      }
      if (!damaged) add(rows, data);
      else {
        skipped();
        // Identical known executions are already covered. All others need a witness.
        for (const { entry, line } of parse(data, rows, () => {})) {
          if (!entry.executedAt) continue;
          const known = executions.get(entry.id);
          if (known && !isDeepStrictEqual(read(known.line), entry)) throw new DamagedJournal(name);
          executions.set(entry.id, { line, stamp: name });
        }
      }
      continue;
    }
    if (id === '-' || id === '+') {
      if (index === 0 && dump) throw new InvalidList();
      const selected = id === '-' && ids.slice(index + 1).every((next) => next.startsWith('?'));
      const name =
        id === '-' ? 'selected journal' : index ? 'live journal/deletions.jsonl' : 'joined journal';
      add(rows, await reader.journal(name), selected);
      continue;
    }
    const codec = new Codec(await reader.frame(1024 ** 2));
    const list = codec.decode(await reader.frame());
    const data = await reader.journal('journal-' + stamp.parse(id) + '.jsonl');
    if (index === 0 && dump) {
      await checkCopies(verify(list, id, dump, id, digest(data)), codec);
    } else verifyJournal(list, id, digest(data));
    add(rows, data);
  }
  await reader.end();
  for (const [key, execution] of executions) {
    const found = rows.get(key);
    if (!found || !isDeepStrictEqual(read(found), read(execution.line)))
      throw new DamagedJournal(execution.stamp);
  }
  return rows;
}

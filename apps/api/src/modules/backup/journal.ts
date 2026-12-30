import { isUtf8 } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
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

type Rows = Map<string, { entry: JournalEntry; line: Buffer }>;

const targets = {
  wedding: ['weddingId'],
  retention: ['weddingId'],
  studio: ['studioId'],
  account: ['userId'],
  guest: ['weddingId', 'guestId'],
  dietary_withdrawal: ['weddingId', 'guestId'],
  day_contact: ['weddingId', 'dayContactId'],
} as const satisfies Record<JournalEntry['kind'], readonly (keyof JournalEntry)[]>;

function* parse(data: Buffer) {
  if (!isUtf8(data)) throw new InvalidList();
  for (const line of data.toString('utf8').split('\n')) {
    if (line) yield { entry: parseJournal(line)[0]!, line };
  }
}

// Keep the exact winning line per request. Holding every cumulative journal until import
// would multiply replay memory by the number of backups.
function add(rows: Rows, data: Buffer, skip?: () => void) {
  let records: Iterable<{ entry: JournalEntry; line: string }> = parse(data);
  if (skip) {
    // A malformed optional snapshot contributes nothing, even if its first lines parse.
    // A readable snapshot with conflicting identities or outcomes must still stop replay.
    try {
      records = [...records];
    } catch {
      skip();
      return;
    }
  }
  for (const { entry, line } of records) {
    if (entry.executedAt) {
      for (const field of targets[entry.kind]) {
        const id = entry[field];
        if (typeof id !== 'string' || !id.trim()) throw new InvalidList();
      }
    }
    const known = rows.get(entry.id)?.entry;
    if (entry.executedAt && entry.cancelledAt) throw new InvalidList();
    if (known) {
      // Only the outcome can change. Never let a repeated id redirect an erasure.
      const { executedAt, cancelledAt } = known;
      if (!isDeepStrictEqual(known, { ...entry, executedAt, cancelledAt })) throw new InvalidList();
      const [merged] = mergeJournal([known], [entry]);
      if (merged!.executedAt && merged!.cancelledAt) throw new InvalidList();
      if (executedAt || cancelledAt) {
        if (!isDeepStrictEqual(known, merged)) throw new InvalidList();
        continue;
      }
    }
    rows.set(entry.id, { entry, line: Buffer.from(line + '\n') });
  }
}

/**
 * The dump pair comes first. A stamp consumes key, list and journal frames. A single
 * journal is optional (?), required (+), or the unverified selection (-). Only later
 * optional snapshots can follow the selection.
 */
export async function joinJournals(
  reader: Awaited<ReturnType<typeof input>>,
  ids: string[],
  dump: Facts | undefined,
  checkCopies: (list: Manifest, codec: Codec) => Promise<void>,
  skipped: () => void = () => {},
) {
  if (!ids.length) throw new InvalidList();
  let rows: Rows = new Map();
  for (const [index, id] of ids.entries()) {
    if (id === '-' || id === '?' || id === '+') {
      if (index === 0 && dump) throw new InvalidList();
      if (id === '-' && ids.slice(index + 1).every((next) => next === '?')) {
        const selected: Rows = new Map();
        add(selected, await reader.frame());
        for (const [key, { entry }] of rows) {
          const found = selected.get(key)?.entry;
          if (!found || !isDeepStrictEqual(mergeJournal([found], [entry]), [found]))
            throw new InvalidList();
        }
        rows = selected;
      } else {
        const warn = id === '?' ? skipped : undefined;
        add(rows, await reader.frame(undefined, warn), warn);
      }
      continue;
    }
    const codec = new Codec(await reader.frame(1024 ** 2));
    const list = codec.decode(await reader.frame());
    const data = await reader.frame();
    stamp.parse(id);
    if (index === 0 && dump) {
      await checkCopies(verify(list, id, dump, id, digest(data)), codec);
    } else verifyJournal(list, id, digest(data));
    add(rows, data);
  }
  await reader.end();
  return rows;
}

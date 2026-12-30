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

// Keep the exact winning line per request. Holding every cumulative journal until import
// would multiply replay memory by the number of backups.
function add(rows: Rows, data: Buffer) {
  if (!isUtf8(data)) throw new InvalidList();
  for (const line of data.toString('utf8').split('\n')) {
    if (!line) continue;
    const entry = parseJournal(line)[0]!;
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

/** The dump pair comes first when present. An unverified selection always comes last. */
export async function joinJournals(
  reader: Awaited<ReturnType<typeof input>>,
  ids: string[],
  dump: Facts | undefined,
  checkCopies: (list: Manifest, codec: Codec) => Promise<void>,
) {
  if (!ids.length) throw new InvalidList();
  const rows: Rows = new Map();
  for (const [index, id] of ids.entries()) {
    if (id === '-') {
      if (index === 0 && dump) throw new InvalidList();
      if (index === ids.length - 1) {
        const selected: Rows = new Map();
        add(selected, await reader.frame());
        for (const [key, { entry }] of rows) {
          const found = selected.get(key)?.entry;
          if (!found || !isDeepStrictEqual(mergeJournal([found], [entry]), [found]))
            throw new InvalidList();
        }
        await reader.end();
        return selected;
      }
      add(rows, await reader.frame());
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

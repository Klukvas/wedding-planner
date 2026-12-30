import { AppError } from '@wp/core/errors';
import type { StorageProvider } from '../../providers/storage/storage.js';
import { present, type Copies } from './copies.js';
import { InvalidList, type Codec, type Entry, type List } from './format.js';

export function reusable(e: Entry, now: Date) {
  const age = now.getTime() - Date.parse(e.storedAt);
  return !e.versionId || (age >= 0 && age < 7 * 86_400_000);
}

async function read(source: StorageProvider, key: string, signal: AbortSignal) {
  try {
    return await source.get(key, signal);
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'not_found') throw error;
    if ((await source.list(undefined, signal)).includes(key)) throw error;
    return null;
  }
}

interface Pass {
  source: StorageProvider;
  sizes: Map<string, number>;
  copies: Copies;
  codec: Codec;
  previous: List[];
  entries: Entry[];
  signal: AbortSignal;
  clock?: () => Date;
}

/** entries starts with pass one's union and remains usable even if a later transfer fails. */
export async function copyPass({
  source,
  sizes,
  copies,
  codec,
  previous,
  entries,
  signal,
  clock = () => new Date(),
}: Pass) {
  if (copies.location === 'bucket' && !codec.overhead) throw new InvalidList();
  const inventory = await copies.inventory(signal);
  const exists = (e: Entry) => present(inventory, e, codec.overhead);
  const done = new Set<string>();
  for (const e of entries) {
    if (!exists(e)) throw new Error();
    done.add(e.key);
  }

  const candidates = new Map<string, Entry>();
  const now = clock();
  for (const list of previous) {
    if (list.location !== copies.location) continue;
    for (const e of list.entries) {
      if (e.bytes !== sizes.get(e.key) || !reusable(e, now) || !exists(e)) continue;
      const other = candidates.get(e.key);
      if (!other || e.storedAt > other.storedAt) candidates.set(e.key, e);
    }
  }
  const pending = new Map<string, number>();
  let remaining = 0;
  for (const [key, bytes] of sizes) {
    if (done.has(key)) continue;
    const match = candidates.get(key);
    if (match) entries.push(match);
    else {
      pending.set(key, bytes);
      remaining += bytes + codec.overhead;
    }
  }

  for (const [key, bytes] of pending) {
    signal.throwIfAborted();
    await copies.space(remaining);
    const data = await read(source, key, signal);
    if (data) {
      if (data.length !== bytes) throw new Error();
      const { entry, body } = codec.pack(key, data, clock());
      await copies.put(entry, body, signal);
      entries.push(entry);
    }
    remaining -= bytes + codec.overhead;
  }
}

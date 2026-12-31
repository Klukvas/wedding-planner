import { AppError } from '@wp/core/errors';
import { S3Storage } from '../../providers/storage/s3.js';
import type { StorageProvider } from '../../providers/storage/storage.js';
import { S3ReadError } from './bucket.js';
import { present, versionKey, type Copies } from './copies.js';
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
  previous: AsyncIterable<List> | List[];
  entries: Entry[];
  // Keys of active rows. One that live storage does not list keeps its earlier copy, so a false
  // "not found" never leaves the last copy unreferenced. Removed rows are never carried.
  wanted?: Set<string>;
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
  wanted = new Set(),
  signal,
  clock = () => new Date(),
}: Pass) {
  if (copies.location === 'bucket' && !codec.overhead) throw new InvalidList();
  const inventory = await copies.inventory(signal);
  const exists = (e: Entry) => {
    if (present(inventory, e, codec.overhead)) return true;
    if (copies.location === 'bucket' && inventory.has(versionKey(e.copy, e.versionId)))
      throw new S3ReadError('backup copy version');
    return false;
  };
  async function intact(entry: Entry) {
    if (!exists(entry)) return false;
    if (copies.location === 'bucket') return true;
    try {
      codec.unpack(entry, await copies.get(entry));
      return true;
    } catch {
      return false;
    }
  }
  const done = new Set<string>();
  for (let i = entries.length - 1; i >= 0; i--) {
    signal.throwIfAborted();
    const e = entries[i]!;
    if (await intact(e)) done.add(e.key);
    else {
      // A carried local copy damaged since the first pass leaves its key absent, not unreadable.
      if (copies.location !== 'local' || !(sizes.has(e.key) || wanted.has(e.key)))
        throw new Error();
      entries[i] = entries.at(-1)!;
      entries.pop();
    }
  }

  // Uploads always get new storage keys, so a key identifies immutable source bytes.
  const candidates = new Map<string, Entry>();
  const now = clock();
  for await (const list of previous) {
    if (list.location !== copies.location) continue;
    for (const e of list.entries) {
      const size = sizes.get(e.key);
      if (
        done.has(e.key) ||
        (size === undefined ? !wanted.has(e.key) : e.bytes !== size) ||
        !reusable(e, now) ||
        !exists(e)
      )
        continue;
      const other = candidates.get(e.key);
      if (!other || e.storedAt > other.storedAt) candidates.set(e.key, e);
    }
  }
  const pending = new Map<string, number>();
  let remaining = 0;
  for (const [key, match] of candidates) {
    if (sizes.has(key)) continue;
    signal.throwIfAborted();
    if (await intact(match)) entries.push(match);
  }
  for (const [key, bytes] of sizes) {
    if (done.has(key)) continue;
    signal.throwIfAborted();
    const match = candidates.get(key);
    if (match && (await intact(match))) entries.push(match);
    else {
      pending.set(key, bytes);
      remaining += bytes + codec.overhead;
    }
  }

  for (const [key, bytes] of pending) {
    signal.throwIfAborted();
    await copies.space(remaining);
    const data = await read(source, key, signal).catch((error: unknown) => {
      if (source instanceof S3Storage && !(error instanceof S3ReadError))
        throw new S3ReadError('live upload');
      throw error;
    });
    if (data) {
      if (data.length !== bytes) {
        if (source instanceof S3Storage) throw new S3ReadError('live upload');
        throw new Error();
      }
      const { entry, body } = codec.pack(key, data, clock());
      await copies.put(entry, body, signal);
      entries.push(entry);
    }
    remaining -= bytes + codec.overhead;
  }
  // Both passes report every kept copy whose live file was missing, including the first pass's.
  return entries.filter((e) => !sizes.has(e.key) && wanted.has(e.key)).map((e) => e.key);
}

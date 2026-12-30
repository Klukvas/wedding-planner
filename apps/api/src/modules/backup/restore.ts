import { open, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { EXPORT_KINDS } from '@wp/core/contracts/print';
import type { Db } from '@wp/db';
import type { StorageProvider } from '../../providers/storage/storage.js';
import { versionKey, type Copies } from './copies.js';
import type { Codec, Entry, Manifest } from './format.js';
import { isUpload, live } from './selection.js';

export async function missingCopies(copies: Copies, entries: Entry[], codec: Codec) {
  const sizes = await copies.inventory();
  const missing = new Set<string>();
  for (const entry of entries) {
    const size = sizes.get(versionKey(entry.copy, entry.versionId));
    if (size === undefined) missing.add(entry.copy);
    // Allowing a missing copy does not authorise restoring a damaged one.
    else if (size !== entry.bytes + codec.overhead) throw new Error();
  }
  return missing;
}

export async function expireExports(db: Db, existing: Set<string>, now = new Date()) {
  const jobs = await db.exportJob.findMany({
    where: { status: 'done', kind: { in: [...EXPORT_KINDS] } },
    select: { id: true, file: { select: { id: true, storageKey: true } } },
  });
  const missing = jobs.filter((job) => !job.file || !existing.has(job.file.storageKey));
  const later = { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  // Update the two expiries independently. Replay may already have shortened either one.
  for (let i = 0; i < missing.length; i += 1000) {
    const batch = missing.slice(i, i + 1000);
    await db.$transaction([
      db.exportJob.updateMany({
        where: { id: { in: batch.map((job) => job.id) }, ...later },
        data: { expiresAt: now },
      }),
      db.storedFile.updateMany({
        where: {
          purpose: 'export',
          id: { in: batch.flatMap((job) => (job.file ? [job.file.id] : [])) },
          ...later,
        },
        data: { expiresAt: now },
      }),
    ]);
  }
  return missing.length;
}

const record = 'restore.log';

async function syncDirectory(root: string) {
  const dir = await open(root, 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}

interface Restore {
  db: Db;
  root: string;
  copies: Copies;
  codec: Codec;
  manifest: Manifest;
  // Rehearsals have no live provider, even for reads.
  storage?: StorageProvider;
  destination?: Pick<Copies, 'space'>;
  allowMissing: boolean;
}

export async function restore({
  db,
  root,
  copies,
  codec,
  manifest,
  storage,
  destination,
  allowMissing,
}: Restore) {
  const { keys } = await live(db);
  const existing = new Set(storage ? await storage.list() : []);
  const needed = manifest.entries.filter((e) => keys.has(e.key) && !existing.has(e.key));
  const missing = allowMissing ? await missingCopies(copies, needed, codec) : new Set<string>();
  // Reserve room on the live volume, which may be quite separate from the backup disk.
  let remaining = needed.reduce((n, e) => n + (missing.has(e.copy) ? 0 : e.bytes), 0);
  const log = storage ? await open(join(root, record), 'wx', 0o600) : undefined;
  let bytes = 0;
  try {
    if (log) await syncDirectory(root);
    for (const entry of needed) {
      if (missing.has(entry.copy)) continue;
      await destination?.space(remaining);
      const data = codec.unpack(entry, await copies.get(entry));
      if (log && storage) {
        // A lost reply from put is also a write. Persist the intent before calling the provider.
        await log.appendFile(entry.key + '\n');
        await log.sync();
        const ext = entry.key.split('.').at(-1)!;
        const type =
          ext === 'docx'
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : ext === 'pdf'
              ? 'application/pdf'
              : ext === 'jpg'
                ? 'image/jpeg'
                : `image/${ext}`;
        await storage.put(entry.key, data, type);
      }
      bytes += data.length;
      remaining -= data.length;
    }
    const expired = storage ? await expireExports(db, existing) : 0;
    return { count: needed.length - missing.size, bytes, missing: missing.size, expired };
  } finally {
    await log?.close();
  }
}

/** Called against the live database, after stopping any surviving writer, on either side of swap. */
export async function recover(root: string, db: Db, storage: StorageProvider) {
  const path = join(root, record);
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return 0;
  }
  // A torn last line cannot have reached put: the terminating newline must have synced first.
  const recorded = text.split('\n').slice(0, -1);
  if (!recorded.every(isUpload)) throw new Error();
  const { keys } = await live(db);
  await storage.list();
  let removed = 0;
  for (const key of recorded) {
    if (keys.has(key)) continue;
    await storage.delete(key);
    removed++;
  }
  await unlink(path);
  await syncDirectory(root);
  return removed;
}

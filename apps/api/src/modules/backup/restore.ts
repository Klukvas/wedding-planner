import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { EXPORT_KINDS } from '@wp/core/contracts/print';
import type { Db } from '@wp/db';
import { UPLOAD_SETTLE_MS } from '../../infra/stored-files.js';
import { FsStorage } from '../../providers/storage/fs.js';
import type { StorageProvider } from '../../providers/storage/storage.js';
import { S3ReadError } from './bucket.js';
import { Local, LocalCopyError, versionKey, type Copies } from './copies.js';
import type { Codec, Entry, Manifest } from './format.js';
import { isUpload, live } from './selection.js';

export async function missingCopies(copies: Copies, entries: Entry[], codec: Codec) {
  const sizes = copies instanceof Local ? undefined : await copies.inventory();
  const missing = new Set<string>();
  for (const entry of entries) {
    const size =
      copies instanceof Local
        ? await copies.size(entry.copy)
        : sizes!.get(versionKey(entry.copy, entry.versionId));
    if (size === undefined) missing.add(entry.copy);
    // Allowing a missing copy does not authorise restoring a damaged one.
    else if (size !== entry.bytes + codec.overhead) {
      if (copies instanceof Local) throw new LocalCopyError(entry.copy);
      throw new S3ReadError('backup copy version');
    }
  }
  return missing;
}

/** The set was made while live storage lacked these files. Restoring it without them is a choice. */
export class AbsentFiles extends Error {}

export function absentFiles(manifest: Manifest, allowMissing: boolean) {
  const absent = manifest.absent?.length ?? 0;
  if (absent && !allowMissing) throw new AbsentFiles();
  return absent;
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

export function syncStorage(storage: StorageProvider) {
  if (storage instanceof FsStorage) execFileSync('sync', { stdio: 'ignore' });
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
  const absent = absentFiles(manifest, allowMissing);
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
      let data: Buffer;
      try {
        data = codec.unpack(entry, await copies.get(entry));
      } catch (error) {
        if (copies instanceof Local) throw new LocalCopyError(entry.copy);
        if (copies.location === 'bucket') throw new S3ReadError('backup copy version');
        throw error;
      }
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
    // Sequential puts: the next intent confirms its predecessor. Confirm the last S3 reply too.
    if (storage && log) {
      if (storage instanceof FsStorage) syncStorage(storage);
      else {
        await log.appendFile('done\n');
        await log.sync();
      }
    }
    const expired = storage ? await expireExports(db, existing) : 0;
    return { count: needed.length - missing.size, bytes, missing: missing.size, expired, absent };
  } finally {
    await log?.close();
  }
}

/** Called against the live database, after stopping any surviving writer, on either side of swap. */
export async function recover(root: string, db: Db, storage: StorageProvider) {
  const logs = (await readdir(root)).filter(
    (name) => name === record || /^restore-[a-f0-9-]+\.pending$/.test(name),
  );
  if (!logs.length) return 0;
  // A replacement server may have only an empty database before its first successful swap.
  const [table] = await db.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass('public."StoredFile"') IS NOT NULL AS present`;
  const keys = table?.present === false ? new Set<string>() : (await live(db)).keys;
  await storage.list();
  let removed = 0;
  for (const name of logs) {
    const path = join(root, name);
    // A torn last line cannot have reached put: the terminating newline must have synced first.
    const recorded = (await readFile(path, 'utf8')).split('\n').slice(0, -1);
    const complete = recorded.at(-1) === 'done';
    if (complete) recorded.pop();
    if (!recorded.every(isUpload)) throw new Error();
    const uncertain = !(storage instanceof FsStorage) && !complete && recorded.length > 0;
    const settling = uncertain && Date.now() < (await stat(path)).mtimeMs + UPLOAD_SETTLE_MS;
    for (const key of name === record ? recorded : recorded.slice(-1)) {
      if (keys.has(key)) continue;
      await storage.delete(key);
      removed++;
    }
    syncStorage(storage);
    // Leave the regular log name free for a retry while the last remote put may still arrive.
    if (!settling) await unlink(path);
    else if (name === record) await rename(path, join(root, `restore-${randomUUID()}.pending`));
    await syncDirectory(root);
  }
  return removed;
}

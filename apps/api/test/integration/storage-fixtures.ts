/** What the storage really holds, compared with what the database still vouches for. */
import { readdir } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import type { TestApp } from './harness.js';

export async function objectKeys(t: TestApp): Promise<string[]> {
  const { storage } = t.config;
  if (storage.driver !== 'fs') throw new Error('The tests run on the file storage');
  const entries = await readdir(storage.dir, { recursive: true, withFileTypes: true }).catch(
    () => [],
  );
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(storage.dir, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

/** Objects that no live row names. A picture's row names the folder of its sizes. */
export async function orphans(t: TestApp): Promise<string[]> {
  const live = await t.db.storedFile.findMany({
    where: { deletedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { storageKey: true, purpose: true },
  });
  const keys = new Set(live.map((row) => row.storageKey));
  const folders = new Set(
    live
      .filter((row) => row.purpose === 'site_photo' || row.purpose === 'ai_image')
      .map((row) => posix.dirname(row.storageKey)),
  );
  // Retired photos keep their files for a day on purpose.
  const retired = await t.db.storedFile.findMany({
    where: { deletedAt: { not: null }, expiresAt: null, purpose: 'site_photo' },
    select: { storageKey: true },
  });
  for (const row of retired) folders.add(posix.dirname(row.storageKey));
  return (await objectKeys(t)).filter(
    (key) => !key.startsWith('journal/') && !keys.has(key) && !folders.has(posix.dirname(key)),
  );
}

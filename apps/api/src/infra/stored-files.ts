/**
 * No object is written before a committed row names it, so that whatever happens to the process
 * afterwards, something still knows what to delete:
 *
 * 1. the row is committed already expired (`pendingUpload`), in a short transaction;
 * 2. the object is uploaded outside any transaction or lock (`upload`);
 * 3. a second short transaction checks what the file was made from and makes the row live
 *    (`activateUpload`). Otherwise the row stays expired and the scan removes the object.
 */
import { posix } from 'node:path';
import type { Db, FilePurpose, Prisma } from '@wp/db';
import type { Logger } from '../common/logger.js';
import { describeError } from '../common/safe-error.js';
import type { StorageProvider } from '../providers/storage/storage.js';
import type { Tx } from './transaction.js';

/**
 * How long after its row an object may still appear: the storage driver gives an upload far less
 * time, and a server that was slow to reply may finish a little later. A removal made earlier is
 * repeated after this, and until then the scan leaves a pending upload alone.
 */
export const UPLOAD_SETTLE_MS = 15 * 60_000;

const BATCH = 500;

interface Named {
  id: string;
  storageKey: string;
  purpose: FilePurpose;
}

/** A row that was never made live is told apart by expiring the moment it was created. */
export function pendingUpload(now = new Date()) {
  return { createdAt: now, expiresAt: now };
}

/** False when something removed the file since its row was committed. */
export async function activateUpload(tx: Tx, id: string, expiresAt: Date | null): Promise<boolean> {
  const { count } = await tx.storedFile.updateMany({
    where: { id, deletedAt: null, expiresAt: { equals: tx.storedFile.fields.createdAt } },
    data: { expiresAt },
  });
  return count > 0;
}

/** A picture is a folder of sizes, named by the largest one. */
async function removeObjects(storage: StorageProvider, file: Named): Promise<void> {
  if (file.purpose === 'site_photo' || file.purpose === 'ai_image') {
    await storage.deletePrefix(posix.dirname(file.storageKey));
  } else {
    await storage.delete(file.storageKey);
  }
}

/**
 * For an upload that will not be made live. `written` says the storage confirmed it, so nothing
 * can appear later and the row may go with the object. It never throws: the caller has its own
 * error to report, and the scan finishes what is left.
 */
export async function abandonUpload(
  db: Db,
  storage: StorageProvider,
  logger: Logger,
  file: Named,
  written: boolean,
): Promise<void> {
  try {
    await db.storedFile.updateMany({
      where: { id: file.id, deletedAt: null },
      data: { expiresAt: new Date() },
    });
    await removeObjects(storage, file);
    if (written) await db.storedFile.deleteMany({ where: { id: file.id } });
  } catch (error) {
    logger.error({ fileId: file.id, err: describeError(error) }, 'Upload was not removed');
  }
}

export async function upload(
  db: Db,
  storage: StorageProvider,
  logger: Logger,
  file: Named,
  write: () => Promise<void>,
): Promise<void> {
  try {
    await write();
  } catch (error) {
    await abandonUpload(db, storage, logger, file, false);
    throw error;
  }
}

/**
 * Call before deleting a wedding or a studio: its rows would go with it, and they are what gets
 * the objects removed if the storage does not do it now.
 */
export async function orphanFiles(tx: Tx, where: Prisma.StoredFileWhereInput): Promise<void> {
  await tx.storedFile.updateMany({
    where,
    data: {
      weddingId: null,
      studioId: null,
      ownerUserId: null,
      originalName: null,
      expiresAt: new Date(),
      deletedAt: null,
    },
  });
}

interface Due extends Named {
  createdAt: Date;
  owned: boolean;
}

/**
 * Removes the objects of every expired row, again on each run until the storage confirms it. A
 * row marked while its upload could still have been running is removed once more afterwards.
 */
export async function sweepStoredFiles(
  db: Db,
  storage: StorageProvider,
  logger: Logger,
  now: Date,
): Promise<void> {
  const settled = new Date(now.getTime() - UPLOAD_SETTLE_MS);
  const due = await db.$queryRaw<Due[]>`
    SELECT "id", "storageKey", "purpose"::text AS "purpose", "createdAt",
      num_nonnulls("weddingId", "studioId") > 0 AS "owned"
    FROM "StoredFile"
    WHERE "expiresAt" <= ${now} AND (
      ("deletedAt" IS NULL AND ("expiresAt" <> "createdAt" OR "createdAt" <= ${settled}))
      OR ("createdAt" <= ${settled}
        AND "deletedAt" < "createdAt" + ${UPLOAD_SETTLE_MS}::int * interval '1 millisecond'))
    ORDER BY "deletedAt" NULLS FIRST, "expiresAt"
    LIMIT ${BATCH}`;
  for (const file of due) {
    // One file the storage refuses must not keep the others past their time.
    try {
      await removeObjects(storage, file);
      // Exports and contracts stay as a record; nobody reads the row of an old picture or logo.
      const kept = file.owned && (file.purpose === 'export' || file.purpose === 'vendor_contract');
      if (!kept && file.createdAt <= settled) {
        await db.storedFile.deleteMany({ where: { id: file.id } });
      } else {
        await db.storedFile.updateMany({ where: { id: file.id }, data: { deletedAt: now } });
      }
    } catch (error) {
      logger.error({ fileId: file.id, err: describeError(error) }, 'Expired file was not deleted');
    }
  }
}

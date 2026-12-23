/**
 * No object is written before a committed row names it, so that whatever happens to the process
 * afterwards, something still knows what to delete:
 *
 * 1. the row is committed already expired (`pendingUpload`), in a short transaction;
 * 2. the object is uploaded outside any transaction or lock (`upload`);
 * 3. a second short transaction checks what the file was made from and makes the row live
 *    (`activateUpload`). Otherwise the row stays expired and the scan removes the object.
 *
 * A row goes, or counts as removed, only after the storage confirmed that its objects are gone.
 */
import { posix } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
const REMOVALS_AT_ONCE = 8;
/** How long a person waits for a removal they asked for; the scan finishes it. */
const REMOVE_WAIT_MS = 2_000;

/** `work` must handle its own errors: it may go on after nobody waits for it. */
export async function briefly(work: Promise<unknown>): Promise<void> {
  await Promise.race([work, sleep(REMOVE_WAIT_MS, undefined, { ref: false })]);
}

/** A few at a time, so that one slow removal does not keep the rest waiting. */
export async function removeEach<T>(
  items: readonly T[],
  remove: (item: T) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !signal?.aborted) await remove(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(REMOVALS_AT_ONCE, items.length) }, worker));
}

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

const isPicture = (purpose: FilePurpose) => purpose === 'site_photo' || purpose === 'ai_image';

/** A picture is a folder of sizes, named by the largest one. */
async function removeObjects(
  storage: StorageProvider,
  file: Named,
  signal?: AbortSignal,
): Promise<void> {
  if (isPicture(file.purpose)) {
    await storage.deletePrefix(posix.dirname(file.storageKey), signal);
  } else {
    await storage.delete(file.storageKey, signal);
  }
}

/**
 * For a file the database has already let go of, marked as expired in the same transaction.
 * A storage failure is not the caller's: the cleanup scan deletes what stays behind.
 */
export async function dropFile(
  db: Db,
  storage: StorageProvider,
  logger: Logger,
  file: { id: string; storageKey: string },
): Promise<void> {
  try {
    await storage.delete(file.storageKey);
    await db.storedFile.updateMany({ where: { id: file.id }, data: { deletedAt: new Date() } });
  } catch (error) {
    logger.error({ fileId: file.id, err: describeError(error) }, 'File was not deleted');
  }
}

/**
 * For an upload that will not be made live. `written` says the storage confirmed it, so nothing
 * can appear later and the row may go with the object. It never throws: the caller has its own
 * error to report, and the scan finishes what is left.
 *
 * A live row is left alone: when only the reply to the activating commit was lost, its object is
 * in use and what it replaced is already gone.
 */
export async function abandonUpload(
  db: Db,
  storage: StorageProvider,
  logger: Logger,
  file: Named,
  written: boolean,
): Promise<void> {
  try {
    // Waits for an activation still committing, and then no longer matches.
    await db.storedFile.updateMany({
      where: { id: file.id, expiresAt: { equals: db.storedFile.fields.createdAt } },
      data: { expiresAt: new Date() },
    });
    const live = await db.storedFile.count({
      where: {
        id: file.id,
        deletedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    if (live > 0) return;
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
  signal?: AbortSignal,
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
    ORDER BY "expiresAt", "id"
    LIMIT ${BATCH}`;
  await removeEach(
    due,
    async (file) => {
      try {
        await removeObjects(storage, file, signal);
        // Exports and contracts stay as a record; nobody reads the row of an old picture or logo.
        const kept =
          file.owned && (file.purpose === 'export' || file.purpose === 'vendor_contract');
        if (!kept && file.createdAt <= settled) {
          await db.storedFile.deleteMany({ where: { id: file.id } });
        } else {
          await db.storedFile.updateMany({ where: { id: file.id }, data: { deletedAt: now } });
        }
      } catch (error) {
        logger.error(
          { fileId: file.id, err: describeError(error) },
          'Expired file was not deleted',
        );
        // To the back of the queue: refused rows must not keep the others from their turn.
        await db.storedFile.updateMany({
          where: { id: file.id },
          data: { expiresAt: new Date() },
        });
      }
    },
    signal,
  );
}

const EXPORT_KEY = /^weddings\/[^/]+\/exports\//;

export interface Reconciliation {
  removed: number;
  failed: number;
  /** Other objects that no row names: reported for a person to look at, never removed here. */
  unnamed: string[];
}

/**
 * After a restore the database is older than the storage, and does not name what was made since
 * the backup. Exports among that are removed: they can be made again, and may hold diet notes
 * that a later withdrawal would no longer find.
 */
export async function reconcileStorage(
  db: Db,
  storage: StorageProvider,
  logger: Logger,
): Promise<Reconciliation> {
  // Listed before the rows are read: a row is committed before its object is written.
  const keys = await storage.list();
  const rows = await db.storedFile.findMany({ select: { storageKey: true, purpose: true } });
  const named = new Set(rows.map((row) => row.storageKey));
  const folders = new Set(
    rows.filter((row) => isPicture(row.purpose)).map((row) => posix.dirname(row.storageKey)),
  );
  const result: Reconciliation = { removed: 0, failed: 0, unnamed: [] };
  const exports: string[] = [];
  for (const key of keys) {
    if (named.has(key) || folders.has(posix.dirname(key)) || key.startsWith('journal/')) continue;
    if (EXPORT_KEY.test(key)) exports.push(key);
    else result.unnamed.push(key);
  }
  await removeEach(exports, async (key) => {
    try {
      await storage.delete(key);
      result.removed += 1;
    } catch (error) {
      result.failed += 1;
      logger.error({ key, err: describeError(error) }, 'Unnamed export was not deleted');
    }
  });
  return result;
}

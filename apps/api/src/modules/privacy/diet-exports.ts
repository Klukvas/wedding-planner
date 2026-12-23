/**
 * Stored files made with diet or allergy notes go as soon as one of those notes is taken back
 * or removed (D17). The row is marked in the same transaction, so nothing serves the file from
 * that moment; the object is removed after the commit, and again by the cleanup scan if the
 * storage did not answer.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { Db } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { describeError } from '../../common/safe-error.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import type { Tx } from '../../infra/transaction.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';

/** On the export, so the page can say why its file is gone. */
export const DATA_REMOVED = 'data_removed';

const sensitiveExports = (weddingId: string) =>
  ({ weddingId, purpose: 'export', containsSensitive: true, deletedAt: null }) as const;

/**
 * Call after the note is changed, in the same transaction: a file being recorded holds the note
 * until it commits, and is seen here. `madeBefore` is for the replay after a restore, which
 * must leave what was made since. Returns the storage keys.
 */
export async function dropDietExports(
  tx: Tx,
  weddingId: string,
  madeBefore?: Date,
): Promise<string[]> {
  const files = await tx.storedFile.findMany({
    where: {
      ...sensitiveExports(weddingId),
      ...(madeBefore ? { createdAt: { lte: madeBefore } } : {}),
    },
    select: { id: true, storageKey: true, expiresAt: true },
  });
  const now = new Date();
  // What had already run out of time was not taken away by this.
  const live = files.filter((f) => !f.expiresAt || f.expiresAt > now).map((f) => f.id);
  await tx.exportJob.updateMany({
    where: { weddingId, fileId: { in: live } },
    data: { expiresAt: now, errorCode: DATA_REMOVED },
  });
  await tx.storedFile.updateMany({ where: { id: { in: live } }, data: { expiresAt: now } });
  return files.map((f) => f.storageKey);
}

@Injectable()
export class DietExports {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /**
   * Removes the marked files now. It never fails the caller, whose change is committed: what
   * stays behind is already refused to everyone and goes with the next cleanup scan.
   */
  async removeDropped(weddingId: string): Promise<void> {
    try {
      const marked = await this.db.storedFile.findMany({
        where: { ...sensitiveExports(weddingId), expiresAt: { lte: new Date() } },
        select: { id: true, storageKey: true },
      });
      for (const file of marked) {
        await this.storage.delete(file.storageKey);
        await this.db.storedFile.update({
          where: { id: file.id },
          data: { deletedAt: new Date() },
        });
      }
    } catch (error) {
      this.logger.error({ weddingId, err: describeError(error) }, 'Export removal failed');
    }
  }
}

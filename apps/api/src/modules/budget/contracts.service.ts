/**
 * Contract files of vendors. The content decides the type, pictures are re-encoded, and a file
 * is only ever handed out as a download to someone who may see the budget.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CONTRACT_MIME, sniffContract } from '@wp/core/budget';
import type { ContractDto } from '@wp/core/contracts/budget';
import { AppError } from '@wp/core/errors';
import type { Db, StoredFile } from '@wp/db';
import sharp from 'sharp';
import type { Logger } from '../../common/logger.js';
import { describeError } from '../../common/safe-error.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { abandonUpload, activateUpload, pendingUpload, upload } from '../../infra/stored-files.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import { lockWedding, transact } from '../../infra/transaction.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { userActor } from '../guests/actor.js';
import type { Caller } from './budget.service.js';

/**
 * For a file the database has already let go of, marked as expired in the same transaction.
 * A storage failure is not the caller's: the cleanup job deletes what stays behind.
 */
export async function dropFile(
  db: Db,
  storage: StorageProvider,
  logger: Logger,
  file: Pick<StoredFile, 'id' | 'storageKey'>,
): Promise<void> {
  try {
    await storage.delete(file.storageKey);
    await db.storedFile.update({ where: { id: file.id }, data: { deletedAt: new Date() } });
  } catch (error) {
    logger.error({ fileId: file.id, err: describeError(error) }, 'Contract file was not deleted');
  }
}

const MAX_PIXELS = 50_000_000;
const MAX_NAME = 120;

/** The name is only ever shown and offered for saving; the key in storage is ours. */
export function safeFileName(name: string, extension: string): string {
  const base = name
    .replace(/^.*[\\/]/, '')
    .replace(/\.[^.]*$/, '')
    .replace(/[\p{Cc}\p{Cf}"<>:|?*]/gu, '')
    .trim();
  return `${[...base].slice(0, MAX_NAME).join('') || 'contract'}.${extension}`;
}

/** Re-encoding drops whatever else travelled inside a picture, such as where it was taken. */
async function reencode(data: Buffer, type: 'jpg' | 'png'): Promise<Buffer> {
  try {
    const image = sharp(data, { limitInputPixels: MAX_PIXELS }).rotate();
    return await (type === 'jpg' ? image.jpeg({ quality: 90 }) : image.png()).toBuffer();
  } catch {
    throw new AppError('unsupported_file', 'The picture could not be read');
  }
}

@Injectable()
export class ContractsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  private async vendor(weddingId: string, vendorId: string) {
    const vendor = await this.db.vendor.findFirst({
      where: { id: vendorId, weddingId },
      include: { contractFile: true },
    });
    if (!vendor) throw new AppError('not_found');
    return vendor;
  }

  async replace(
    { context, session }: Caller,
    vendorId: string,
    received: { data: Buffer; name: string },
  ): Promise<ContractDto> {
    const weddingId = context.wedding.id;
    await this.plans.assertFeature(weddingId, 'budget');
    await this.vendor(weddingId, vendorId);
    const type = sniffContract(received.data);
    if (!type) throw new AppError('unsupported_file', 'Only PDF, JPG, PNG and DOCX are accepted');
    const data =
      type === 'jpg' || type === 'png' ? await reencode(received.data, type) : received.data;
    const mimeType = CONTRACT_MIME[type];
    const originalName = safeFileName(received.name, type);
    const storageKey = `weddings/${weddingId}/contracts/${randomUUID()}.${type}`;

    const file = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      return tx.storedFile.create({
        data: {
          weddingId,
          purpose: 'vendor_contract',
          storageKey,
          mimeType,
          sizeBytes: data.length,
          originalName,
          ...pendingUpload(),
        },
      });
    });
    await upload(this.db, this.storage, this.logger, file, () =>
      this.storage.put(storageKey, data, mimeType),
    );

    let previous: StoredFile | null = null;
    try {
      await transact(this.db, async (tx) => {
        await lockWedding(tx, weddingId);
        const vendor = await tx.vendor.findFirst({
          where: { id: vendorId, weddingId },
          include: { contractFile: true },
        });
        if (!vendor) throw new AppError('not_found');
        previous = vendor.contractFile;
        if (previous) {
          await tx.storedFile.update({
            where: { id: previous.id },
            data: { expiresAt: new Date() },
          });
        }
        if (!(await activateUpload(tx, file.id, null))) throw new AppError('unavailable');
        await tx.vendor.update({ where: { id: vendorId }, data: { contractFileId: file.id } });
        await this.activity.record(
          {
            weddingId,
            actor: userActor(session),
            action: 'vendor.contract_uploaded',
            entityType: 'vendor',
            entityId: vendorId,
          },
          tx,
        );
      });
    } catch (error) {
      await abandonUpload(this.db, this.storage, this.logger, file, true);
      throw error;
    }
    // Assigned inside the transaction, which narrowing does not follow.
    const replaced = previous as StoredFile | null;
    if (replaced) await dropFile(this.db, this.storage, this.logger, replaced);
    return { name: originalName, sizeBytes: data.length, mimeType };
  }

  async download(
    weddingId: string,
    vendorId: string,
  ): Promise<{ data: Buffer; name: string; type: string }> {
    const file = (await this.vendor(weddingId, vendorId)).contractFile;
    if (!file || file.deletedAt) throw new AppError('not_found');
    return {
      data: await this.storage.get(file.storageKey),
      name: file.originalName ?? 'contract',
      type: file.mimeType,
    };
  }

  async remove({ context, session }: Caller, vendorId: string): Promise<void> {
    const weddingId = context.wedding.id;
    await this.plans.assertFeature(weddingId, 'budget');
    const vendor = await this.vendor(weddingId, vendorId);
    if (!vendor.contractFile) throw new AppError('not_found');
    await this.db.$transaction([
      this.db.vendor.update({ where: { id: vendor.id }, data: { contractFileId: null } }),
      this.db.storedFile.update({
        where: { id: vendor.contractFile.id },
        data: { expiresAt: new Date() },
      }),
    ]);
    await dropFile(this.db, this.storage, this.logger, vendor.contractFile);
    await this.activity.record({
      weddingId,
      actor: userActor(session),
      action: 'vendor.contract_deleted',
      entityType: 'vendor',
      entityId: vendorId,
    });
  }
}

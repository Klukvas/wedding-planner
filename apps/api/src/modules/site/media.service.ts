import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { SiteImage } from '@wp/core/contracts/site';
import { AppError } from '@wp/core/errors';
import {
  focusOf,
  IMAGE_FORMATS,
  SITE_FILE_LIMIT,
  widthsFor,
  type ImageFormat,
} from '@wp/core/site/media';
import type { Db, FilePurpose, Prisma, StoredFile } from '@wp/db';
import type { RequestHandler } from 'express';
import sharp from 'sharp';
import type { Logger } from '../../common/logger.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import {
  abandonUpload,
  activateUpload,
  briefly,
  pendingUpload,
  removeEach,
  upload,
} from '../../infra/stored-files.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import { lockWedding, transact } from '../../infra/transaction.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { PhotoQueue } from './photo-queue.js';

const photos = new PhotoQueue();
const uploadSignal = new AsyncLocalStorage<AbortSignal>();

// Multer has already consumed the request by the time a photo waits. The response
// still tells us when the browser leaves, without keeping the whole request in the queue.
const trackUpload: RequestHandler = (req, res, next) => {
  if (req.method !== 'POST' || !req.is('multipart/form-data')) return next();
  const controller = new AbortController();
  res.once('close', () => controller.abort(new AppError('bad_request', 'Upload cancelled')));
  uploadSignal.run(controller.signal, next);
};

/** A phone photo is about 12 megapixels; anything far beyond that is not a photo. */
const MAX_INPUT_PIXELS = 60_000_000;
const MAX_EDGE = { width: 1600, height: 2400 };
const ACCEPTED = new Set(['jpeg', 'png', 'webp']);
/**
 * Variants of one picture encoded at a time. Each holds a thread of the pool that password
 * hashing and file access share, and memory of its own, so not all of them at once.
 */
const ENCODERS = 2;
/** How long a removed photo stays readable: a partner's open tab may still be showing it. */
const RETIRED_HOURS = 24;

export const PICTURE_PURPOSES: FilePurpose[] = ['site_photo', 'ai_image'];

const folder = (weddingId: string, fileId: string) => `weddings/${weddingId}/site/${fileId}`;

interface Variant {
  width: number;
  format: ImageFormat;
  data: Buffer;
}

/**
 * Turns whatever was uploaded into our own raster files: the camera's rotation is applied,
 * every piece of metadata (location included) is dropped, and nothing of the original is kept.
 */
export function encodePicture(input: Buffer, signal = uploadSignal.getStore()) {
  return photos.run(() => encode(input, signal), signal);
}

async function encode(input: Buffer, signal?: AbortSignal) {
  let raw;
  try {
    const source = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
    const { format, compression } = await source.metadata();
    const avif = format === 'heif' && compression === 'av1';
    if (!format || !(ACCEPTED.has(format) || avif)) throw new AppError('unsupported_file');
    signal?.throwIfAborted();
    raw = await source
      .rotate()
      .resize({ ...MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('unsupported_file', 'The picture cannot be read');
  }
  const { data, info } = raw;
  const pixels = () =>
    sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
  const variants: Variant[] = [];
  // Largest first: the two longest encodings then run side by side.
  const queue = widthsFor(info.width)
    .reverse()
    .flatMap((width) => IMAGE_FORMATS.map((format) => ({ width, format })));
  // A failed encoder must not release the photo slot while its sibling is still running.
  const results = await Promise.allSettled(
    Array.from({ length: ENCODERS }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        signal?.throwIfAborted();
        const resized = pixels().resize({ width: next.width });
        const encoded =
          next.format === 'webp'
            ? resized.webp({ quality: 80 })
            : resized.avif({ quality: 55, effort: 3 });
        variants.push({ ...next, data: await encoded.toBuffer() });
      }
    }),
  );
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
  signal?.throwIfAborted();
  return { width: info.width, height: info.height, variants };
}

@Injectable()
export class SiteMedia implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly cron: CronRegistry,
    host: HttpAdapterHost,
  ) {
    // The background worker has no HTTP adapter.
    host.httpAdapter?.use(trackUpload);
  }

  onModuleInit(): void {
    this.cron.register('retired-pictures', (now, signal) => this.purge(now, signal));
  }

  /** Takes a photo out of use; its files go later. */
  async retire(file: StoredFile, now = new Date()): Promise<void> {
    await this.db.storedFile.update({ where: { id: file.id }, data: { deletedAt: now } });
  }

  private async purge(now: Date, signal?: AbortSignal): Promise<void> {
    const files = await this.db.storedFile.findMany({
      where: {
        purpose: 'site_photo',
        deletedAt: { lte: new Date(now.getTime() - RETIRED_HOURS * 3_600_000) },
      },
      // Refused ones go to the back of the queue, by the date drop() gives them.
      orderBy: [{ expiresAt: { sort: 'asc', nulls: 'first' } }, { deletedAt: 'asc' }],
      take: 500,
    });
    await this.drop(files, signal);
  }

  async store(
    weddingId: string,
    purpose: 'site_photo' | 'ai_image',
    input: Buffer,
    owner: { userId?: string; name?: string } = {},
  ): Promise<StoredFile> {
    const picture = await encodePicture(input);
    const id = randomUUID();
    const prefix = folder(weddingId, id);
    const largest = picture.variants.find((v) => v.width === picture.width && v.format === 'webp')!;
    const row = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      // Refused before anything is uploaded; checked again when the picture goes live.
      await this.assertRoom(tx, weddingId);
      return tx.storedFile.create({
        data: {
          id,
          weddingId,
          ownerUserId: owner.userId,
          originalName: owner.name?.slice(0, 200),
          purpose,
          storageKey: `${prefix}/${picture.width}.webp`,
          mimeType: 'image/webp',
          sizeBytes: largest.data.length,
          width: picture.width,
          height: picture.height,
          ...pendingUpload(),
        },
      });
    });
    await upload(this.db, this.storage, this.logger, row, async () => {
      for (const { width, format, data } of picture.variants) {
        await this.storage.put(`${prefix}/${width}.${format}`, data, `image/${format}`);
      }
    });
    try {
      let evicted: StoredFile[] = [];
      const stored = await transact(this.db, async (tx) => {
        await lockWedding(tx, weddingId);
        evicted = await this.makeRoom(tx, weddingId);
        if (!(await activateUpload(tx, id, null))) throw new AppError('unavailable');
        return tx.storedFile.findUniqueOrThrow({ where: { id } });
      });
      await briefly(this.drop(evicted));
      return stored;
    } catch (error) {
      await abandonUpload(this.db, this.storage, this.logger, row, true);
      throw error;
    }
  }

  private async assertRoom(tx: Prisma.TransactionClient, weddingId: string): Promise<void> {
    const used = await tx.storedFile.count({
      where: { weddingId, purpose: { in: PICTURE_PURPOSES }, deletedAt: null, expiresAt: null },
    });
    if (used >= SITE_FILE_LIMIT) throw new AppError('limit_reached', 'Too many pictures');
  }

  /**
   * The quota of a wedding's pictures, under its lock. It is on what is stored, so removed photos
   * still waiting for their purge count: the longest removed of them go early to make room, and
   * only pictures in use can fill it up.
   */
  private async makeRoom(tx: Prisma.TransactionClient, weddingId: string): Promise<StoredFile[]> {
    await this.assertRoom(tx, weddingId);
    // Pictures still being uploaded, or given up on, are not counted.
    const where = { weddingId, purpose: { in: PICTURE_PURPOSES }, expiresAt: null };
    const excess = (await tx.storedFile.count({ where })) + 1 - SITE_FILE_LIMIT;
    if (excess <= 0) return [];
    return tx.storedFile.findMany({
      where: { ...where, deletedAt: { not: null } },
      orderBy: { deletedAt: 'asc' },
      take: excess,
    });
  }

  /** One file the storage refuses must not keep the others past their time. */
  private async drop(files: readonly StoredFile[], signal?: AbortSignal): Promise<void> {
    await removeEach(
      files,
      async (file) => {
        try {
          await this.remove(file, signal);
        } catch (error) {
          this.logger.error({ err: error, fileId: file.id }, 'Removed photo was not deleted');
          await this.db.storedFile.updateMany({
            where: { id: file.id },
            data: { expiresAt: new Date() },
          });
        }
      },
      signal,
    );
  }

  async remove(file: StoredFile, signal?: AbortSignal): Promise<void> {
    if (!file.weddingId) return;
    await this.storage.deletePrefix(folder(file.weddingId, file.id), signal);
    await this.db.storedFile.deleteMany({ where: { id: file.id } });
  }

  describe(file: StoredFile, base: string, alt = ''): SiteImage {
    const width = file.width ?? 0;
    const height = file.height ?? 0;
    const { focalX: x, focalY: y } = file;
    return {
      id: file.id,
      src: `${base}/${file.id}`,
      width,
      height,
      widths: widthsFor(width),
      alt,
      // The default is worked out here, so no page has to carry the rule.
      focus: focusOf({ width, height, ...(x === null || y === null ? null : { focus: { x, y } }) }),
    };
  }

  /** `name` is "{width}.{format}", already checked against that shape. */
  async read(file: StoredFile, name: string) {
    const [width, format] = name.split('.') as [string, ImageFormat];
    const widths = widthsFor(file.width ?? 0);
    const wanted = widths.indexOf(Number(width));
    if (!file.weddingId || wanted < 0) throw new AppError('not_found');
    const prefix = folder(file.weddingId, file.id);
    // A picture stored before a size was added has no file of it: the next larger one stands in.
    for (const stored of widths.slice(wanted, -1)) {
      const key = `${prefix}/${stored}.${format}`;
      if (await this.storage.exists(key)) {
        return { data: await this.storage.get(key), type: `image/${format}` };
      }
    }
    const data = await this.storage.get(`${prefix}/${widths.at(-1)}.${format}`);
    return { data, type: `image/${format}` };
  }
}

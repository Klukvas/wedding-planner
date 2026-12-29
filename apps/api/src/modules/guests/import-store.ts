/**
 * Previews of a guest list wait in an UNLOGGED Postgres table, packed with gzip, until they are
 * committed or expire. They used to sit in the main Redis without a bound, next to the queues
 * and the sign-in limits. Sessions are in Postgres.
 */
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { AppError } from '@wp/core/errors';
import type { Db } from '@wp/db';
import type { Redis } from 'ioredis';
import type { Logger } from '../../common/logger.js';
import { heavyWork } from '../../infra/heavy-work.js';
import { DB } from '../../infra/tokens.js';
import { transact, type Tx } from '../../infra/transaction.js';

const MiB = 1024 * 1024;

export interface PreviewLimits {
  /** The JSON before packing. */
  unpackedBytes: number;
  /** What one row may hold; the migration checks it too. */
  packedBytes: number;
  perUser: number;
  /** Packed bytes of every live preview together. */
  totalBytes: number;
  keepMinutes: number;
}

export const PREVIEW_LIMITS: PreviewLimits = {
  unpackedBytes: 16 * MiB,
  packedBytes: 1 * MiB,
  perUser: 3,
  totalBytes: 64 * MiB,
  keepMinutes: 30,
};

export const PREVIEW_LIMITS_TOKEN = Symbol('PREVIEW_LIMITS');

/** Previews free their room within half an hour at most, most of them much sooner. */
const RETRY_AFTER_SECONDS = 60;
/** Serializes admission across every API process; no other advisory lock uses this number. */
const ADMISSION_LOCK = 72_291_001;
/** With the person's id, serializes one person's admissions; the two-key form is its own space. */
const PERSON_LOCK = 72_291_002;

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

// The screen already explains this answer for a file with too many rows.
const tooLarge = () =>
  new AppError('payload_too_large', 'The list is too large to keep', {
    maxRows: LIMITS.importMaxRows,
  });

/** Never the Sync variants: a large list would hold the event loop for the whole request. */
export async function pack(value: unknown, limits = PREVIEW_LIMITS): Promise<Buffer> {
  const json = Buffer.from(JSON.stringify(value), 'utf8');
  if (json.length > limits.unpackedBytes) throw tooLarge();
  const packed = await gzipAsync(json);
  // Only near-random content packs this badly; real lists shrink to a fraction.
  if (packed.length > limits.packedBytes) throw tooLarge();
  return packed;
}

export async function unpack<T>(data: Uint8Array, limits = PREVIEW_LIMITS): Promise<T> {
  let json: Buffer;
  try {
    json = await gunzipAsync(data, { maxOutputLength: limits.unpackedBytes });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
    throw error;
  }
  return JSON.parse(json.toString('utf8')) as T;
}

export interface PreviewOwner {
  weddingId: string;
  userId: string;
}

interface DataRow {
  data: Uint8Array;
}

@Injectable()
export class ImportStore {
  private readonly limits: PreviewLimits;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Optional() @Inject(PREVIEW_LIMITS_TOKEN) limits?: PreviewLimits,
  ) {
    this.limits = limits ?? PREVIEW_LIMITS;
  }

  /**
   * Keeps a new preview and returns its id. One per person and wedding, the earlier one goes;
   * the oldest of the person's others goes past the per-person limit. No limit per wedding, so
   * members cannot lock each other out. A full store refuses and changes nothing.
   */
  async save(owner: PreviewOwner, value: unknown): Promise<string> {
    // Packed before the lock is taken, so the lock is held only for a few short statements.
    const data = await pack(value, this.limits);
    const id = randomUUID();
    await transact(this.db, (tx) => this.admit(tx, owner, id, data));
    return id;
  }

  private async admit(tx: Tx, { weddingId, userId }: PreviewOwner, id: string, data: Buffer) {
    // The person's own rows go first, under their own lock: a running commit can hold one of
    // them, and only this person should wait for it, not everyone behind the lock for all.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PERSON_LOCK}::int, hashtext(${userId}))`;
    await tx.$executeRaw`
      DELETE FROM "ImportPreview"
      WHERE "userId" = ${userId} AND ("weddingId" = ${weddingId} OR "expiresAt" <= now())`;
    await tx.$executeRaw`
      DELETE FROM "ImportPreview" WHERE "id" IN (
        SELECT "id" FROM "ImportPreview" WHERE "userId" = ${userId}
        ORDER BY "createdAt" DESC, "id" DESC OFFSET ${this.limits.perUser - 1})`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADMISSION_LOCK})`;
    const [{ used }] = await tx.$queryRaw<[{ used: number }]>`
      SELECT coalesce(sum("size"), 0)::int AS "used" FROM "ImportPreview"
      WHERE "expiresAt" > now()`;
    if (used + data.length > this.limits.totalBytes) {
      throw new AppError('unavailable', 'Too many lists are waiting to be imported', {
        retryAfter: RETRY_AFTER_SECONDS,
      });
    }
    // The clock after the lock, so that "oldest" follows the order of admission.
    await tx.$executeRaw`
      INSERT INTO "ImportPreview" ("id", "weddingId", "userId", "data", "size", "expiresAt", "createdAt")
      VALUES (${id}, ${weddingId}, ${userId}, ${data}, ${data.length},
        now() + make_interval(mins => ${this.limits.keepMinutes}), clock_timestamp())`;
  }

  /** A new mapping of the same file: only the time is extended, the data is not written again. */
  async renew<T>({ weddingId, userId }: PreviewOwner, id: string): Promise<T | null> {
    const rows = await this.db.$queryRaw<DataRow[]>`
      UPDATE "ImportPreview"
      SET "expiresAt" = now() + make_interval(mins => ${this.limits.keepMinutes})
      WHERE "id" = ${id} AND "weddingId" = ${weddingId} AND "userId" = ${userId}
        AND "expiresAt" > now()
      RETURNING "data"`;
    return this.unpacked<T>(rows[0], userId);
  }

  async read<T>({ weddingId, userId }: PreviewOwner, id: string): Promise<T | null> {
    const rows = await this.db.$queryRaw<DataRow[]>`
      SELECT "data" FROM "ImportPreview"
      WHERE "id" = ${id} AND "weddingId" = ${weddingId} AND "userId" = ${userId}
        AND "expiresAt" > now()`;
    return this.unpacked<T>(rows[0], userId);
  }

  /** Up to 16 MiB of JSON: it waits its turn like the first parse, after the query is done. */
  private async unpacked<T>(row: DataRow | undefined, userId: string): Promise<T | null> {
    if (!row) return null;
    return heavyWork(() => unpack<T>(row.data, this.limits), undefined, userId);
  }

  /**
   * Takes the preview inside the caller's transaction: of two commits only one finds it, and a
   * rollback puts it back for another try. The data under one id never changes.
   */
  async claim(tx: Tx, { weddingId, userId }: PreviewOwner, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      DELETE FROM "ImportPreview"
      WHERE "id" = ${id} AND "weddingId" = ${weddingId} AND "userId" = ${userId}
        AND "expiresAt" > now()
      RETURNING "id"`;
    return rows.length > 0;
  }
}

/** Reads never see an expired row; this only gives the room back. */
export async function sweepPreviews(db: Db | Tx): Promise<number> {
  return db.$executeRaw`DELETE FROM "ImportPreview" WHERE "expiresAt" <= now()`;
}

/** Previews of the releases that kept them in Redis, under import:{wedding}:{id}. */
export async function dropLegacyPreviews(redis: Redis, logger: Logger): Promise<number> {
  let removed = 0;
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', 'import:*', 'COUNT', 500);
      cursor = next;
      if (keys.length > 0) removed += await redis.unlink(...keys);
    } while (cursor !== '0');
    if (removed > 0) logger.info({ removed }, 'Old guest list previews removed from Redis');
  } catch (error) {
    logger.error({ err: error, removed }, 'Old guest list previews could not be removed');
  }
  return removed;
}

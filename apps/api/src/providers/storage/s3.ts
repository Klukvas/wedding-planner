import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  type GetObjectCommandOutput,
  HeadObjectCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { AppError } from '@wp/core/errors';
import {
  assertStorageKey,
  ConditionalWritesIgnored,
  limited,
  StorageConflict,
  STORAGE_LIMITS,
  type StorageProvider,
  type Versioned,
} from './storage.js';

export interface S3Options {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  /** Convenience for local MinIO; production buckets are provisioned by the owner. */
  createMissingBucket: boolean;
  /** Backup workers must prove absence before omitting or replacing data. */
  backupReads?: boolean;
  /** Overrides every time limit; for tests. */
  timeoutMs?: number;
}

// An empty HTTP response can deserialize to a successful page with no fields.
export function checkBackupPage(
  page: ListObjectsV2CommandOutput,
  bucket: string,
  prefix: string,
  seen: Set<string>,
) {
  if (
    page.$metadata.httpStatusCode !== 200 ||
    typeof page.IsTruncated !== 'boolean' ||
    (page.Name !== undefined && page.Name !== bucket) ||
    (page.Prefix !== undefined && page.Prefix !== prefix) ||
    (page.KeyCount !== undefined && page.KeyCount !== (page.Contents?.length ?? 0)) ||
    page.IsTruncated !== !!page.NextContinuationToken ||
    (page.NextContinuationToken && seen.has(page.NextContinuationToken)) ||
    page.Contents?.some(({ Key, Size }) => !Key || !Number.isSafeInteger(Size) || Size! < 0)
  )
    throw new Error();
  if (page.NextContinuationToken) seen.add(page.NextContinuationToken);
}

const errorName = (error: unknown) => (error as { name?: string }).name;
const status = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;

/** Only a 404 for the key itself, or for its current delete marker, proves it absent. */
function provenAbsent(error: unknown): boolean {
  const name = errorName(error);
  const headers = (error as { $response?: { headers?: Record<string, string> } }).$response
    ?.headers;
  const deleted = name === 'NotFound' && headers?.['x-amz-delete-marker'] === 'true';
  return status(error) === 404 && (name === 'NoSuchKey' || deleted);
}

// An empty HTTP response can deserialize to a successful reply with no fields.
function whole(out: GetObjectCommandOutput, data: Buffer): boolean {
  return (
    out.$metadata.httpStatusCode === 200 &&
    !out.DeleteMarker &&
    !out.ContentRange &&
    (out.ContentLength === undefined || out.ContentLength === data.length)
  );
}

/**
 * What a refused conditional write means. Concurrent writers get 409 or 412; a replacement whose
 * object is gone gets 404. A missing bucket and every other answer are failures of their own.
 */
function refusal(error: unknown, replacing: boolean): unknown {
  const code = status(error);
  if (code === 412 || code === 409) return new StorageConflict();
  if (replacing && code === 404 && errorName(error) !== 'NoSuchBucket')
    return new StorageConflict();
  if (code === 501) return new ConditionalWritesIgnored();
  return error;
}

// Under journal/, which the stored-file sweep and the file copies leave alone.
const CONDITION_CHECK_KEY = 'journal/conditional-check';

type Condition = { IfMatch: string } | { IfNoneMatch: '*' } | Record<string, never>;

interface CallOptions {
  abortSignal: AbortSignal;
}

export class S3Storage implements StorageProvider {
  private readonly client: S3Client;
  private ready: Promise<void> | undefined;
  private conditions: Promise<void> | undefined;

  constructor(private readonly options: S3Options) {
    this.client = new S3Client({
      endpoint: options.endpoint,
      region: options.region,
      forcePathStyle: options.forcePathStyle,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
      // Several S3-compatible services reject the newer default checksum headers.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }

  private call<T>(
    ms: number,
    signal: AbortSignal | undefined,
    work: (options: CallOptions) => Promise<T>,
  ): Promise<T> {
    return limited(this.options.timeoutMs ?? ms, signal, (abortSignal) => work({ abortSignal }));
  }

  private ensureBucket(): Promise<void> {
    if (!this.options.createMissingBucket) return Promise.resolve();
    // Shared by every upload waiting for it, so no single caller may abort it.
    this.ready ??= this.call(STORAGE_LIMITS.command, undefined, (options) =>
      this.client.send(new CreateBucketCommand({ Bucket: this.options.bucket }), options),
    ).then(
      () => undefined,
      (error: unknown) => {
        const name = errorName(error);
        if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') {
          this.ready = undefined;
          throw error;
        }
      },
    );
    return this.ready;
  }

  private async upload(
    key: string,
    data: Buffer,
    contentType: string,
    signal: AbortSignal | undefined,
    condition: Condition = {},
  ): Promise<void> {
    await this.call(STORAGE_LIMITS.upload, signal, async (options) => {
      await this.ensureBucket();
      options.abortSignal.throwIfAborted();
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.options.bucket,
          Key: key,
          Body: data,
          ContentType: contentType,
          ...condition,
        }),
        options,
      );
    });
  }

  async put(key: string, data: Buffer, contentType: string, signal?: AbortSignal): Promise<void> {
    assertStorageKey(key);
    await this.upload(key, data, contentType, signal);
  }

  private fetch(key: string, signal?: AbortSignal) {
    return this.call(STORAGE_LIMITS.transfer, signal, async (options) => {
      const out = await this.client.send(
        new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
        options,
      );
      // The client stops listening once the reply has begun; the body is closed by hand.
      const body = out.Body as unknown as Readable;
      const stop = () => body.destroy(options.abortSignal.reason as Error);
      options.abortSignal.addEventListener('abort', stop, { once: true });
      if (options.abortSignal.aborted) stop();
      return { out, data: Buffer.from(await out.Body!.transformToByteArray()) };
    });
  }

  async get(key: string, signal?: AbortSignal): Promise<Buffer> {
    assertStorageKey(key);
    try {
      const { out, data } = await this.fetch(key, signal);
      if (this.options.backupReads && !whole(out, data)) throw new Error();
      return data;
    } catch (error) {
      if (this.options.backupReads ? provenAbsent(error) : errorName(error) === 'NoSuchKey')
        throw new AppError('not_found');
      throw error;
    }
  }

  async readVersioned(key: string, signal?: AbortSignal): Promise<Versioned | null> {
    assertStorageKey(key);
    let fetched;
    try {
      fetched = await this.fetch(key, signal);
    } catch (error) {
      if (provenAbsent(error)) return null;
      throw error;
    }
    const { out, data } = fetched;
    if (!whole(out, data) || !data.length || !out.ETag) {
      throw new Error(`Storage gave an incomplete answer for ${key}`);
    }
    return { data, version: out.ETag };
  }

  async putIfVersion(
    key: string,
    data: Buffer,
    contentType: string,
    version: string | null,
    signal?: AbortSignal,
  ): Promise<void> {
    assertStorageKey(key);
    await this.honoursConditions();
    const condition = version === null ? { IfNoneMatch: '*' as const } : { IfMatch: version };
    try {
      await this.upload(key, data, contentType, signal, condition);
    } catch (error) {
      throw refusal(error, version !== null);
    }
  }

  /**
   * Once per process, a second create of the same object must be refused. A provider that
   * accepts it would let conditional writers undo each other without a word.
   */
  private honoursConditions(): Promise<void> {
    // Shared by every write waiting for it, so no single caller may abort it.
    this.conditions ??= this.checkConditions().catch((error: unknown) => {
      this.conditions = undefined;
      throw error;
    });
    return this.conditions;
  }

  private async checkConditions(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.upload(CONDITION_CHECK_KEY, Buffer.from('1'), 'text/plain', undefined, {
          IfNoneMatch: '*',
        });
      } catch (error) {
        // A refusal on the first write is proof too: the object is left from an earlier check.
        const refused = refusal(error, false);
        if (refused instanceof StorageConflict) return;
        throw refused;
      }
    }
    throw new ConditionalWritesIgnored('Storage accepted a write it was asked to refuse');
  }

  async exists(key: string, signal?: AbortSignal): Promise<boolean> {
    assertStorageKey(key);
    try {
      await this.call(STORAGE_LIMITS.command, signal, (options) =>
        this.client.send(new HeadObjectCommand({ Bucket: this.options.bucket, Key: key }), options),
      );
      return true;
    } catch (error) {
      if (errorName(error) === 'NotFound') return false;
      throw error;
    }
  }

  async delete(key: string, signal?: AbortSignal): Promise<void> {
    assertStorageKey(key);
    await this.call(STORAGE_LIMITS.command, signal, (options) =>
      this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }), options),
    );
  }

  /** The keys under "prefix/", a page at a time, each request with its own limit. */
  private async *pages(prefix: string | undefined, signal?: AbortSignal) {
    const seen = this.options.backupReads ? new Set<string>() : undefined;
    let token: string | undefined;
    do {
      const page = await this.call(STORAGE_LIMITS.command, signal, (options) =>
        this.client.send(
          new ListObjectsV2Command({
            Bucket: this.options.bucket,
            Prefix: prefix && `${prefix}/`,
            ContinuationToken: token,
          }),
          options,
        ),
      );
      if (seen) checkBackupPage(page, this.options.bucket, prefix ? prefix + '/' : '', seen);
      yield (page.Contents ?? []).map((object) => object.Key!);
      token = page.NextContinuationToken;
    } while (token);
  }

  async deletePrefix(prefix: string, signal?: AbortSignal): Promise<void> {
    assertStorageKey(prefix);
    let refused = 0;
    for await (const keys of this.pages(prefix, signal)) {
      if (keys.length === 0) continue;
      const reply = await this.call(STORAGE_LIMITS.transfer, signal, (options) =>
        this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.options.bucket,
            Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
          }),
          options,
        ),
      );
      // A reply of success lists the objects it did not remove.
      refused += reply.Errors?.length ?? 0;
    }
    if (refused > 0) throw new Error(`Storage kept ${refused} object(s)`);
  }

  async list(prefix?: string, signal?: AbortSignal): Promise<string[]> {
    if (prefix) assertStorageKey(prefix);
    const all: string[] = [];
    for await (const keys of this.pages(prefix, signal)) all.push(...keys);
    return all;
  }
}

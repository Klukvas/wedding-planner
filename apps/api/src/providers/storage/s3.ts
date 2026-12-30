import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { AppError } from '@wp/core/errors';
import { assertStorageKey, limited, STORAGE_LIMITS, type StorageProvider } from './storage.js';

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

interface CallOptions {
  abortSignal: AbortSignal;
}

export class S3Storage implements StorageProvider {
  private readonly client: S3Client;
  private ready: Promise<void> | undefined;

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

  async put(key: string, data: Buffer, contentType: string, signal?: AbortSignal): Promise<void> {
    assertStorageKey(key);
    await this.call(STORAGE_LIMITS.upload, signal, async (options) => {
      await this.ensureBucket();
      options.abortSignal.throwIfAborted();
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.options.bucket,
          Key: key,
          Body: data,
          ContentType: contentType,
        }),
        options,
      );
    });
  }

  async get(key: string, signal?: AbortSignal): Promise<Buffer> {
    assertStorageKey(key);
    try {
      return await this.call(STORAGE_LIMITS.transfer, signal, async (options) => {
        const out = await this.client.send(
          new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
          options,
        );
        // The client stops listening once the reply has begun; the body is closed by hand.
        const body = out.Body as unknown as Readable;
        const stop = () => body.destroy(options.abortSignal.reason as Error);
        options.abortSignal.addEventListener('abort', stop, { once: true });
        if (options.abortSignal.aborted) stop();
        const data = Buffer.from(await out.Body!.transformToByteArray());
        if (
          this.options.backupReads &&
          (out.$metadata.httpStatusCode !== 200 ||
            out.DeleteMarker ||
            out.ContentRange ||
            (out.ContentLength !== undefined && out.ContentLength !== data.length))
        )
          throw new Error();
        return data;
      });
    } catch (error) {
      const name = errorName(error);
      const { $metadata, $response } = error as {
        $metadata?: { httpStatusCode?: number };
        $response?: { headers?: Record<string, string> };
      };
      const deleted = name === 'NotFound' && $response?.headers?.['x-amz-delete-marker'] === 'true';
      if (
        this.options.backupReads
          ? $metadata?.httpStatusCode === 404 && (name === 'NoSuchKey' || deleted)
          : name === 'NoSuchKey'
      )
        throw new AppError('not_found');
      throw error;
    }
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

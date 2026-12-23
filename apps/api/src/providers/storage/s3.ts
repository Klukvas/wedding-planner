import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { AppError } from '@wp/core/errors';
import { assertStorageKey, type StorageProvider } from './storage.js';

export interface S3Options {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  /** Convenience for local MinIO; production buckets are provisioned by the owner. */
  createMissingBucket: boolean;
}

const errorName = (error: unknown) => (error as { name?: string }).name;

/** An upload must end: the cleanup of stored files counts on it (infra/stored-files.ts). */
const PUT_LIMIT_MS = 120_000;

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

  private ensureBucket(): Promise<void> {
    if (!this.options.createMissingBucket) return Promise.resolve();
    this.ready ??= this.client.send(new CreateBucketCommand({ Bucket: this.options.bucket })).then(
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

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    assertStorageKey(key);
    await this.ensureBucket();
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
      }),
      { abortSignal: AbortSignal.timeout(PUT_LIMIT_MS) },
    );
  }

  async get(key: string): Promise<Buffer> {
    assertStorageKey(key);
    try {
      const out = await this.client.send(
        new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
      );
      return Buffer.from(await out.Body!.transformToByteArray());
    } catch (error) {
      if (errorName(error) === 'NoSuchKey') throw new AppError('not_found');
      throw error;
    }
  }

  async exists(key: string): Promise<boolean> {
    assertStorageKey(key);
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.options.bucket, Key: key }));
      return true;
    } catch (error) {
      if (errorName(error) === 'NotFound') return false;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    assertStorageKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }));
  }

  async deletePrefix(prefix: string): Promise<void> {
    assertStorageKey(prefix);
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.options.bucket,
          Prefix: `${prefix}/`,
          ContinuationToken: token,
        }),
      );
      const objects = (page.Contents ?? []).map((object) => ({ Key: object.Key! }));
      if (objects.length > 0) {
        await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.options.bucket,
            Delete: { Objects: objects, Quiet: true },
          }),
        );
      }
      token = page.NextContinuationToken;
    } while (token);
  }
}

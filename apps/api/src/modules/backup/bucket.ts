import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { limited, STORAGE_LIMITS } from '../../providers/storage/storage.js';
import { versionKey, type Copies } from './copies.js';
import type { Entry } from './format.js';

export function backupBucket(env: NodeJS.ProcessEnv) {
  const {
    BACKUP_S3_BUCKET: bucket,
    BACKUP_S3_ACCESS_KEY_ID: accessKeyId,
    BACKUP_S3_SECRET_ACCESS_KEY: secretAccessKey,
  } = env;
  if (!bucket || !accessKeyId || !secretAccessKey) throw new Error();
  const client = new S3Client({
    endpoint: env.BACKUP_S3_ENDPOINT || undefined,
    region: env.BACKUP_S3_REGION || 'us-east-1',
    forcePathStyle: !!env.BACKUP_S3_ENDPOINT,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return new Bucket(client, bucket);
}

export class Bucket implements Copies {
  readonly location = 'bucket';
  constructor(
    private readonly client: Pick<S3Client, 'send'>,
    private readonly bucket: string,
  ) {}

  async inventory(signal?: AbortSignal) {
    const sizes = new Map<string, number>();
    let KeyMarker: string | undefined;
    let VersionIdMarker: string | undefined;
    for (;;) {
      const page = await limited(STORAGE_LIMITS.command, signal, (abortSignal) =>
        this.client.send(
          new ListObjectVersionsCommand({
            Bucket: this.bucket,
            Prefix: 'files/',
            KeyMarker,
            VersionIdMarker,
          }),
          { abortSignal },
        ),
      );
      for (const v of page.Versions ?? []) {
        if (!v.Key || !v.VersionId || v.Size === undefined) throw new Error();
        sizes.set(versionKey(v.Key, v.VersionId), v.Size);
      }
      if (!page.IsTruncated) return sizes;
      if (
        !page.NextKeyMarker ||
        (page.NextKeyMarker === KeyMarker && page.NextVersionIdMarker === VersionIdMarker)
      )
        throw new Error();
      KeyMarker = page.NextKeyMarker;
      VersionIdMarker = page.NextVersionIdMarker;
    }
  }

  async space() {}

  async put(entry: Entry, body: Buffer, signal?: AbortSignal) {
    if (body.length !== entry.bytes + 28) throw new Error();
    const result = await limited(STORAGE_LIMITS.upload, signal, (abortSignal) =>
      this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: entry.copy,
          Body: body,
          ContentMD5: createHash('md5').update(body).digest('base64'),
          IfNoneMatch: '*',
        }),
        { abortSignal },
      ),
    );
    if (!result.VersionId || result.VersionId === 'null') throw new Error();
    entry.versionId = result.VersionId;
  }

  get(entry: Entry) {
    if (!entry.versionId) throw new Error();
    return limited(STORAGE_LIMITS.transfer, undefined, async (abortSignal) => {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: entry.copy,
          VersionId: entry.versionId,
        }),
        { abortSignal },
      );
      const body = result.Body!;
      const stop = () => (body as Readable).destroy();
      if (abortSignal.aborted || result.ContentLength !== entry.bytes + 28) {
        stop();
        throw new Error();
      }
      abortSignal.addEventListener('abort', stop, { once: true });
      try {
        return Buffer.from(await body.transformToByteArray());
      } finally {
        abortSignal.removeEventListener('abort', stop);
      }
    });
  }
}

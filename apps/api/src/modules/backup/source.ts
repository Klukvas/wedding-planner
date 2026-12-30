import { lstat, readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import type { AppConfig } from '../../config/env.js';
import { FsStorage } from '../../providers/storage/fs.js';
import { checkBackupPage, S3Storage } from '../../providers/storage/s3.js';
import {
  assertStorageKey,
  limited,
  STORAGE_LIMITS,
  type StorageProvider,
} from '../../providers/storage/storage.js';
import { S3ReadError } from './bucket.js';
import { isUpload } from './selection.js';

type Config = AppConfig['storage'];

class LiveDirectory extends FsStorage {
  constructor(private readonly dir: string) {
    super(dir);
  }

  override list(prefix?: string, signal?: AbortSignal) {
    return limited(STORAGE_LIMITS.transfer, signal, async () => {
      if (prefix) assertStorageKey(prefix);
      const root = prefix ? join(this.dir, prefix) : this.dir;
      try {
        if (!(await lstat(root)).isDirectory()) throw new Error();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      // Once the root exists, ENOENT anywhere in the walk invalidates the entire listing.
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile())
        .map((entry) =>
          relative(this.dir, join(entry.parentPath, entry.name)).split(sep).join('/'),
        );
    });
  }
}

class LiveBucket extends S3Storage {
  override async list(prefix?: string, signal?: AbortSignal) {
    try {
      return await super.list(prefix, signal);
    } catch {
      throw new S3ReadError('live bucket listing');
    }
  }
}

export function storage(config: Config): StorageProvider {
  return config.driver === 'fs'
    ? new LiveDirectory(config.dir)
    : new LiveBucket({ ...config, createMissingBucket: false, backupReads: true });
}

// StorageProvider.list discards sizes. Keep the sizes from the same S3 pages to avoid a HEAD per key.
export async function sourceSizes(
  config: Config,
  source: StorageProvider,
  keys: Set<string>,
  signal: AbortSignal,
) {
  const sizes = new Map<string, number>();
  let unknown = 0;
  const selected = (key: string) => {
    if (keys.has(key)) return true;
    if (
      !key.startsWith('journal/') &&
      !key.endsWith('.tmp') &&
      !/^weddings\/[^/]+\/exports\//.test(key) &&
      !isUpload(key)
    )
      unknown++;
    return false;
  };
  if (config.driver === 'fs') {
    for (const key of await source.list(undefined, signal)) {
      signal.throwIfAborted();
      if (!selected(key)) continue;
      try {
        sizes.set(key, (await stat(join(config.dir, key))).size);
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
          (await source.list(undefined, signal)).includes(key)
        )
          throw error;
      }
    }
  } else {
    const { endpoint, region, forcePathStyle, accessKeyId, secretAccessKey } = config;
    const client = new S3Client({
      endpoint,
      region,
      forcePathStyle,
      credentials: { accessKeyId, secretAccessKey },
    });
    try {
      const seen = new Set<string>();
      let token: string | undefined;
      do {
        const page = await limited(STORAGE_LIMITS.command, signal, (abortSignal) =>
          client.send(
            new ListObjectsV2Command({ Bucket: config.bucket, ContinuationToken: token }),
            { abortSignal },
          ),
        );
        checkBackupPage(page, config.bucket, '', seen);
        for (const item of page.Contents ?? []) {
          if (selected(item.Key!)) sizes.set(item.Key!, item.Size!);
        }
        token = page.NextContinuationToken;
      } while (token);
    } catch {
      throw new S3ReadError('live bucket listing');
    } finally {
      client.destroy();
    }
  }
  return { sizes, unknown };
}

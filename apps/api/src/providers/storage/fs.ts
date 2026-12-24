import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from '@wp/core/errors';
import { assertStorageKey, limited, STORAGE_LIMITS, type StorageProvider } from './storage.js';

export class FsStorage implements StorageProvider {
  constructor(private readonly root: string) {}

  private path(key: string): string {
    assertStorageKey(key);
    return join(this.root, key);
  }

  put(key: string, data: Buffer, _contentType?: string, signal?: AbortSignal): Promise<void> {
    return limited(STORAGE_LIMITS.upload, signal, async (either) => {
      const path = this.path(key);
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      await writeFile(temporary, data, { signal: either });
      // The caller has been told it failed: the object must not appear afterwards.
      either.throwIfAborted();
      await rename(temporary, path);
    });
  }

  get(key: string, signal?: AbortSignal): Promise<Buffer> {
    return limited(STORAGE_LIMITS.transfer, signal, async (either) => {
      try {
        return await readFile(this.path(key), { signal: either });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError('not_found');
        throw error;
      }
    });
  }

  exists(key: string, signal?: AbortSignal): Promise<boolean> {
    return limited(STORAGE_LIMITS.command, signal, async () => {
      try {
        return (await stat(this.path(key))).isFile();
      } catch {
        return false;
      }
    });
  }

  delete(key: string, signal?: AbortSignal): Promise<void> {
    return limited(STORAGE_LIMITS.command, signal, async () => {
      const path = this.path(key);
      await rm(path, { force: true });
      // A process that died while writing leaves the content under a temporary name.
      const names = await readdir(dirname(path)).catch(() => []);
      for (const name of names) {
        if (name.startsWith(`${basename(path)}.`) && name.endsWith('.tmp')) {
          await rm(join(dirname(path), name), { force: true });
        }
      }
    });
  }

  deletePrefix(prefix: string, signal?: AbortSignal): Promise<void> {
    return limited(STORAGE_LIMITS.transfer, signal, () =>
      rm(this.path(prefix), { recursive: true, force: true }),
    );
  }

  list(prefix?: string, signal?: AbortSignal): Promise<string[]> {
    return limited(STORAGE_LIMITS.transfer, signal, async () => {
      const directory = prefix ? this.path(prefix) : this.root;
      const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return [];
          throw error;
        },
      );
      return entries
        .filter((entry) => entry.isFile())
        .map((entry) =>
          relative(this.root, join(entry.parentPath, entry.name)).split(sep).join('/'),
        );
    });
  }
}

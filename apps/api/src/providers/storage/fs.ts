import { link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppError } from '@wp/core/errors';
import {
  assertStorageKey,
  limited,
  StorageConflict,
  STORAGE_LIMITS,
  type StorageProvider,
  type Versioned,
} from './storage.js';

/**
 * Conditional writes hold a lock file beside the object; the containers share the volume.
 * A holder keeps it at most HOLD_MS, so one older than STALE_MS was left by a killed process.
 * A waiter gives up after WAIT_MS, long enough to see such a lock go stale and break it.
 */
const LOCK = { HOLD_MS: STORAGE_LIMITS.transfer, STALE_MS: 90_000, WAIT_MS: 120_000, POLL_MS: 100 };

const within = (ms: number, signal?: AbortSignal) =>
  signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);

const versionOf = (data: Buffer) => createHash('sha256').update(data).digest('hex');

async function readOrNull(path: string, signal?: AbortSignal): Promise<Buffer | null> {
  try {
    return await readFile(path, { signal });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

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

  readVersioned(key: string, signal?: AbortSignal): Promise<Versioned | null> {
    return limited(STORAGE_LIMITS.transfer, signal, async (either) => {
      const data = await readOrNull(this.path(key), either);
      if (!data) return null;
      if (!data.length) throw new Error(`Stored ${key} is empty`);
      return { data, version: versionOf(data) };
    });
  }

  async putIfVersion(
    key: string,
    data: Buffer,
    _contentType: string,
    version: string | null,
    signal?: AbortSignal,
  ): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    const lock = await this.lock(`${path}.lock`, signal);
    try {
      // Awaited in full, never left running: the lock goes only once this work has ended.
      const either = within(LOCK.HOLD_MS, signal);
      const current = await readOrNull(path, either);
      if ((current && versionOf(current)) !== (version ?? null)) throw new StorageConflict();
      const temporary = `${path}.${randomUUID()}.tmp`;
      await writeFile(temporary, data, { signal: either });
      either.throwIfAborted();
      await rename(temporary, path);
    } finally {
      await this.unlock(lock);
    }
  }

  // Not under limited(): a lock taken after the caller gave up would never be released.
  private async lock(path: string, signal?: AbortSignal) {
    const either = within(LOCK.WAIT_MS, signal);
    const token = randomUUID();
    for (;;) {
      either.throwIfAborted();
      try {
        await writeFile(path, token, { flag: 'wx' });
        return { path, token };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      await this.breakStale(path);
      await sleep(LOCK.POLL_MS, undefined, { signal: either }).catch(() => {});
    }
  }

  /**
   * Moves the lock aside first, so that of two waiters only one removes it. A lock taken
   * meanwhile by someone else is not the stale one and goes back in place.
   */
  private async breakStale(path: string) {
    let held: Buffer;
    let since: number;
    try {
      held = await readFile(path);
      since = (await stat(path)).mtimeMs;
    } catch {
      return;
    }
    if (Date.now() - since < LOCK.STALE_MS) return;
    const aside = `${path}.${randomUUID()}.stale`;
    try {
      await rename(path, aside);
    } catch {
      return;
    }
    const moved = await readOrNull(aside);
    if (moved && !moved.equals(held)) await link(aside, path).catch(() => {});
    await rm(aside, { force: true });
  }

  /** Removes the lock only while it is still the holder's own. */
  private async unlock({ path, token }: { path: string; token: string }) {
    const current = await readOrNull(path);
    if (current?.toString() === token) await rm(path, { force: true });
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

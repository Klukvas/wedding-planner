export interface StorageProvider {
  put(key: string, data: Buffer, contentType: string, signal?: AbortSignal): Promise<void>;
  /** Throws AppError not_found when the object does not exist. */
  get(key: string, signal?: AbortSignal): Promise<Buffer>;
  exists(key: string, signal?: AbortSignal): Promise<boolean>;
  delete(key: string, signal?: AbortSignal): Promise<void>;
  /** Removes every object under "prefix/"; throws unless all of them are gone. */
  deletePrefix(prefix: string, signal?: AbortSignal): Promise<void>;
  /** Every key under "prefix/", or every key there is. */
  list(prefix?: string, signal?: AbortSignal): Promise<string[]>;
  /**
   * The object with its version, or null only once its absence is proven. An empty object is an
   * error: for the deletion journal, whose writers never store one, it can only be a bad answer.
   */
  readVersioned(key: string, signal?: AbortSignal): Promise<Versioned | null>;
  /**
   * Replaces only the version that was read; with null, writes only where nothing is stored.
   * Throws StorageConflict when another writer came first.
   */
  putIfVersion(
    key: string,
    data: Buffer,
    contentType: string,
    version: string | null,
    signal?: AbortSignal,
  ): Promise<void>;
}

export interface Versioned {
  data: Buffer;
  version: string;
}

/** The object changed since it was read: read again, merge again, write again. */
export class StorageConflict extends Error {
  override name = 'StorageConflict';
}

/** Without honoured conditions two writers can silently undo each other. */
export class ConditionalWritesIgnored extends Error {
  override name = 'ConditionalWritesIgnored';
}

export const STORAGE = Symbol('STORAGE');

/**
 * No call outlives its limit: a hung one would hold a request or a scheduled scan for ever,
 * and the cleanup of stored files counts on uploads ending (infra/stored-files.ts).
 */
export const STORAGE_LIMITS = { upload: 120_000, transfer: 60_000, command: 15_000 };

/** Ends with the work, or once the signal aborts, whether or not the work listens to it. */
export function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function limited<T>(
  ms: number,
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const limit = AbortSignal.timeout(ms);
  const either = signal ? AbortSignal.any([signal, limit]) : limit;
  either.throwIfAborted();
  return unlessAborted(work(either), either);
}

export function assertStorageKey(key: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,500}$/.test(key) || key.split('/').includes('..')) {
    throw new Error(`Invalid storage key: ${key}`);
  }
}

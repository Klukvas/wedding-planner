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

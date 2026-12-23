export interface StorageProvider {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  /** Throws AppError not_found when the object does not exist. */
  get(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** Removes every object under "prefix/"; used by wedding and account deletion. */
  deletePrefix(prefix: string): Promise<void>;
}

export const STORAGE = Symbol('STORAGE');

export function assertStorageKey(key: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,500}$/.test(key) || key.split('/').includes('..')) {
    throw new Error(`Invalid storage key: ${key}`);
  }
}

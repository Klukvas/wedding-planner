import {
  access,
  constants,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  statfs,
} from 'node:fs/promises';
import { join } from 'node:path';
import { copyName, NoRoom, type Entry, type List } from './format.js';

export interface Copies {
  location: List['location'];
  inventory(signal?: AbortSignal): Promise<Map<string, number>>;
  space(bytes: number): Promise<void>;
  put(entry: Entry, body: Buffer, signal?: AbortSignal): Promise<void>;
  get(entry: Entry): Promise<Buffer>;
}

export function present(sizes: Map<string, number>, entry: Entry, overhead: number) {
  return sizes.get(versionKey(entry.copy, entry.versionId)) === entry.bytes + overhead;
}

export function versionKey(copy: string, version?: string) {
  return version ? `${copy}:${version}` : copy;
}

export function reserve(
  { bsize, bavail, blocks }: { bsize: number; bavail: number; blocks: number },
  bytes: number,
) {
  if (bavail * bsize - bytes < Math.max(2 * 1024 ** 3, (blocks * bsize) / 10)) throw new NoRoom();
}

// Only the random copy name and its date may reach a restore diagnostic.
export function copyLabel(copy: string) {
  if (!copyName.test(copy)) throw new Error();
  const [, date, name] = copy.split('/');
  return 'Local copy ' + name + ' in ' + date;
}

export class LocalCopyError extends Error {
  constructor(copy: string) {
    super(copyLabel(copy));
  }
}

// Only the files subdirectory is mounted. Its parent holds the host-owned lists.
export class Local implements Copies {
  readonly location = 'local';
  constructor(
    readonly root: string,
    private readonly free: (
      path: string,
    ) => Promise<{ bsize: number; bavail: number; blocks: number }> = statfs,
  ) {}

  private path(copy: string) {
    if (!copyName.test(copy)) throw new Error();
    return join(this.root, copy.slice('files/'.length));
  }

  async inventory(signal?: AbortSignal) {
    const sizes = new Map<string, number>();
    for (const dir of await readdir(this.root, { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^\d{8}$/.test(dir.name)) continue;
      for (const file of await readdir(join(this.root, dir.name), { withFileTypes: true })) {
        signal?.throwIfAborted();
        const copy = `files/${dir.name}/${file.name}`;
        if (file.isFile() && copyName.test(copy))
          sizes.set(copy, (await lstat(this.path(copy))).size);
      }
    }
    return sizes;
  }

  async space(bytes: number) {
    if (bytes > 0) reserve(await this.free(this.root), bytes);
  }

  async put(entry: Entry, body: Buffer, signal?: AbortSignal) {
    const path = this.path(entry.copy);
    const dir = join(this.root, entry.copy.split('/')[1]!);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory()) throw new Error();
    const file = await open(path, 'wx', 0o600);
    try {
      try {
        await file.writeFile(body, { signal });
        await file.sync();
      } finally {
        await file.close();
      }
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
  }

  // Only ENOENT is waivable. A directory listing omits links and special
  // files, so check the actual dated directory and object named by the list.
  async size(copy: string) {
    const path = this.path(copy);
    const dir = join(this.root, copy.split('/')[1]!);
    try {
      if (!(await lstat(dir)).isDirectory()) throw new Error();
      const file = await lstat(path);
      if (!file.isFile()) throw new Error();
      await access(path, constants.R_OK);
      return file.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new LocalCopyError(copy);
    }
  }

  async get(entry: Entry) {
    if ((await this.size(entry.copy)) === undefined) throw new LocalCopyError(entry.copy);
    return readFile(this.path(entry.copy));
  }

  /** The host owns retention of the pairs and lists. Only sweep after reading every survivor. */
  async prune(kept: AsyncIterable<List> | List[]) {
    const referenced = new Set<string>();
    for await (const list of kept) {
      if (list.location === 'local') for (const entry of list.entries) referenced.add(entry.copy);
    }
    let removed = 0;
    for (const copy of (await this.inventory()).keys()) {
      if (referenced.has(copy)) continue;
      await rm(this.path(copy));
      removed++;
    }
    return removed;
  }
}

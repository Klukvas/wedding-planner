import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '@wp/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UPLOAD_SETTLE_MS } from '../../src/infra/stored-files.js';
import { Local } from '../../src/modules/backup/copies.js';
import {
  Codec,
  NoRoom,
  digest,
  unfinished,
  type Manifest,
} from '../../src/modules/backup/format.js';
import { AbsentFiles, missingCopies, recover, restore } from '../../src/modules/backup/restore.js';
import { FsStorage } from '../../src/providers/storage/fs.js';

const key = 'weddings/w/site/p/480.avif';
const row = {
  weddingId: 'w',
  studioId: null,
  purpose: 'site_photo',
  storageKey: 'weddings/w/site/p/600.webp',
  deletedAt: null,
  expiresAt: null,
};
const codec = new Codec(randomBytes(32));
const data = randomBytes(20);
const { entry, body } = codec.pack(key, data, new Date());
const manifest: Manifest = {
  ...unfinished('20300101T000000Z', 'local', [entry]),
  kind: 'manifest',
  dump: digest(data),
  journal: digest(data),
  gone: 0,
};
const query = vi.fn();
const db = { $queryRaw: query, exportJob: { findMany: async () => [] } } as unknown as Db;
let root: string;
let copies: Local;
let storage: FsStorage;
const log = () => join(root, 'restore.log');
const run = (allowMissing = false) =>
  restore({ db, root, copies, codec, manifest, storage, allowMissing });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wp-restore-'));
  copies = new Local(root);
  storage = new FsStorage(join(root, 'storage'));
  query.mockResolvedValue([row]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it('records before put, survives a lost reply and keeps evidence until recovery succeeds', async () => {
  await copies.put(entry, body);
  const put = storage.put.bind(storage);
  vi.spyOn(storage, 'put').mockImplementation(async (k, b) => {
    expect(await readFile(log(), 'utf8')).toBe(key + '\n');
    await put(k, b);
    throw new Error('reply lost');
  });
  await expect(run()).rejects.toThrow('reply lost');
  query.mockRejectedValueOnce(new Error('db'));
  await expect(recover(root, db, storage)).rejects.toThrow('db');
  query.mockResolvedValue([]);
  vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('refused'));
  await expect(recover(root, db, storage)).rejects.toThrow('refused');
  expect(await readFile(log(), 'utf8')).toBe(key + '\n');
  expect(await recover(root, db, storage)).toBe(1);
  expect(await storage.list()).toEqual([]);
  expect(await recover(root, db, storage)).toBe(0);
});

it('never infers absence on listing failure and never overwrites an existing variant', async () => {
  await storage.put(key, data);
  vi.spyOn(storage, 'list').mockRejectedValueOnce(new Error('unavailable'));
  vi.spyOn(storage, 'exists').mockResolvedValue(false);
  await expect(run()).rejects.toThrow('unavailable');
  expect((await run()).count).toBe(0);
  expect(await storage.get(key)).toEqual(data);
  expect(await readFile(log(), 'utf8')).toBe('');
});

it('restores a set that names absent files only when missing files are allowed', async () => {
  await copies.put(entry, body);
  const incomplete = { ...manifest, absent: ['weddings/w/site/p/600.avif'] };
  const attempt = (allowMissing: boolean) =>
    restore({ db, root, copies, codec, manifest: incomplete, storage, allowMissing });
  await expect(attempt(false)).rejects.toThrow(AbsentFiles);
  await expect(readFile(log())).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await storage.list()).toEqual([]);
  expect(await attempt(true)).toMatchObject({ count: 1, missing: 0, absent: 1 });
  expect(await storage.get(key)).toEqual(data);
  await rm(log());
  expect(await run()).toMatchObject({ count: 0, absent: 0 });
});

it('does not let allow-missing bypass authentication, even during rehearsal', async () => {
  expect((await missingCopies(copies, [entry], codec)).size).toBe(1);
  const damaged = Buffer.from(body);
  damaged[0] = damaged[0]! ^ 1;
  await copies.put(entry, damaged);
  expect((await missingCopies(copies, [entry], codec)).size).toBe(0);
  await expect(
    restore({ db, root, copies, codec, manifest, allowMissing: true }),
  ).rejects.toThrow();
  await expect(readFile(log())).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['file', 'directory'])(
  'refuses a linked copy %s even when missing files are allowed',
  async (part) => {
    await copies.put(entry, body);
    const [, date, name] = entry.copy.split('/');
    const path = join(root, date!, part === 'file' ? name! : '');
    await rename(path, path + '-saved');
    await symlink(path + '-saved', path);
    await expect(missingCopies(copies, [entry], codec)).rejects.toThrow(name);
    await expect(run(true)).rejects.toThrow(name);
    await expect(run()).rejects.toThrow(name);
    expect(await storage.list()).toEqual([]);
  },
);

it('identifies a local copy on read failure and same-size damage without disclosing the upload key', async () => {
  const name = entry.copy.split('/').at(-1)!;
  await copies.put(entry, Buffer.alloc(body.length));
  vi.spyOn(copies, 'get').mockRejectedValueOnce(new Error(key));
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(
      restore({ db, root, copies, codec, manifest, allowMissing: false }),
    ).rejects.toMatchObject({
      message: 'Local copy ' + name + ' in ' + entry.copy.split('/')[1],
    });
  }
});

it('preflight detects truncation and recovery refuses a malformed record', async () => {
  await copies.put(entry, body.subarray(1));
  await expect(missingCopies(copies, [entry], codec)).rejects.toThrow();
  await expect(run(true)).rejects.toThrow();
  await writeFile(log(), 'journal/deletions.jsonl\n');
  await expect(recover(root, db, storage)).rejects.toThrow();
  expect(await readFile(log(), 'utf8')).toContain('journal');
});

it('reserves the missing bytes on the destination before downloading or writing', async () => {
  await copies.put(entry, body);
  const space = vi.fn().mockRejectedValue(new NoRoom());
  const get = vi.spyOn(copies, 'get');
  await expect(
    restore({
      db,
      root,
      copies,
      codec,
      manifest,
      storage,
      allowMissing: false,
      destination: { space },
    }),
  ).rejects.toBeInstanceOf(NoRoom);
  expect(space).toHaveBeenCalledWith(data.length);
  expect(get).not.toHaveBeenCalled();
  expect(await storage.list()).toEqual([]);
});

it('retries a delayed remote put after settlement without blocking a new restore', async () => {
  await copies.put(entry, body);
  const remote = {
    list: storage.list.bind(storage),
    get: storage.get.bind(storage),
    exists: storage.exists.bind(storage),
    delete: vi.fn(storage.delete.bind(storage)),
    deletePrefix: storage.deletePrefix.bind(storage),
    readVersioned: storage.readVersioned.bind(storage),
    putIfVersion: storage.putIfVersion.bind(storage),
    put: vi.fn().mockRejectedValueOnce(new Error('timeout')),
  };
  const attempt = () =>
    restore({ db, root, copies, codec, manifest, storage: remote, allowMissing: false });
  await expect(attempt()).rejects.toThrow('timeout');
  query.mockResolvedValue([]);
  expect(await recover(root, db, remote)).toBe(1);
  expect(await readdir(root)).toContainEqual(expect.stringMatching(/\.pending$/));
  await attempt();
  await storage.put(key, data);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + UPLOAD_SETTLE_MS + 1000);
  expect(await recover(root, db, remote)).toBe(1);
  expect(await storage.list()).toEqual([]);
  expect(await recover(root, db, remote)).toBe(0);
  expect(remote.delete).toHaveBeenCalledTimes(2);
});

it('keeps the log on a failed query and cleans up a server with no StoredFile table', async () => {
  await writeFile(log(), key + '\n');
  await storage.put(key, data);
  query.mockResolvedValueOnce([{ present: true }]).mockRejectedValueOnce(new Error('denied'));
  await expect(recover(root, db, storage)).rejects.toThrow('denied');
  expect(await readFile(log(), 'utf8')).toContain(key);
  query.mockResolvedValueOnce([{ present: false }]).mockRejectedValue(new Error('missing table'));
  expect(await recover(root, db, storage)).toBe(1);
  expect(await storage.list()).toEqual([]);
});

it('fails before swap and retains the log after removal if filesystem sync fails', async () => {
  await copies.put(entry, body);
  vi.stubEnv('PATH', root);
  try {
    await expect(run()).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await storage.list()).toEqual([key]);
    query.mockResolvedValue([]);
    await expect(recover(root, db, storage)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await storage.list()).toEqual([]);
    expect(await readFile(log(), 'utf8')).toContain(key);
  } finally {
    vi.unstubAllEnvs();
  }
  expect(await recover(root, db, storage)).toBe(1);
});

import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '@wp/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Local } from '../../src/modules/backup/copies.js';
import {
  Codec,
  NoRoom,
  digest,
  unfinished,
  type Manifest,
} from '../../src/modules/backup/format.js';
import { missingCopies, recover, restore } from '../../src/modules/backup/restore.js';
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

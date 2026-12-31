import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AppError } from '@wp/core/errors';
import { afterEach, expect, it, vi } from 'vitest';
import { Bucket } from '../../src/modules/backup/bucket.js';
import { Local, reserve, versionKey } from '../../src/modules/backup/copies.js';
import { copyPass } from '../../src/modules/backup/copy.js';
import {
  Codec,
  digest,
  InvalidList,
  NoRoom,
  unfinished,
  type Entry,
} from '../../src/modules/backup/format.js';
import { Readable } from 'node:stream';
import { input } from '../../src/modules/backup/input.js';
import { retention } from '../../src/modules/backup/retention.js';
import { sourceSizes, storage } from '../../src/modules/backup/source.js';
import { FsStorage } from '../../src/providers/storage/fs.js';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, readdir: vi.fn(fs.readdir) };
});

const dirs: string[] = [];
async function directory() {
  const root = await mkdtemp(join(tmpdir(), 'wp-copy-'));
  dirs.push(root);
  return root;
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const key = 'studios/s/logo/a.png';
const stamp = '20300101T000000Z';
const time = Date.parse('2030-01-01T00:00:00Z');
const day = 86_400_000;
const codec = new Codec(randomBytes(32));
const data = randomBytes(12);
const signal = new AbortController().signal;
const metadata = { $metadata: { httpStatusCode: 200 } };
const versionPage = { ...metadata, Name: 'private', Prefix: 'files/', IsTruncated: false };
const sizes = new Map([[key, data.length]]);

it('keeps the newest pair and complete set beyond 30 days but drops old unfinished work', () => {
  const inventory = [
    'set 20291201T000000Z',
    'pair 20291204T000000Z',
    'set 20291202T000000Z',
    'other 20291231T235959Z.999999999',
    'other 20300101T000000Z',
    '',
  ].join('\n');
  expect(retention(inventory, new Date(time + 30 * day))).toBe('01101');
  expect(retention(inventory, new Date(time + 30 * day + 1000))).toBe('01100');
  expect(() => retention(inventory.slice(0, -1), new Date(time))).toThrow();
});

it('paginates versions, ignores delete markers, pins GET and sends a checksum for locked writes', async () => {
  const { entry, body } = codec.pack(key, data, new Date(time));
  const send = vi
    .fn()
    .mockResolvedValueOnce({ VersionId: 'first' })
    .mockResolvedValueOnce({
      ...versionPage,
      IsTruncated: true,
      NextKeyMarker: entry.copy,
      NextVersionIdMarker: 'second',
      Versions: [{ Key: entry.copy, Size: 1, VersionId: 'second' }],
      DeleteMarkers: [{ Key: entry.copy }],
    })
    .mockResolvedValueOnce({
      ...versionPage,
      Versions: [{ Key: entry.copy, Size: body.length, VersionId: 'first' }],
    })
    .mockResolvedValueOnce({
      ...metadata,
      VersionId: 'first',
      ContentLength: body.length,
      Body: { transformToByteArray: async () => body },
    });
  const bucket = new Bucket({ send }, 'private');
  await bucket.put(entry, body);
  expect(send.mock.calls[0]![0].input).toMatchObject({
    ContentMD5: createHash('md5').update(body).digest('base64'),
    IfNoneMatch: '*',
  });
  expect((await bucket.inventory()).get(versionKey(entry.copy, 'first'))).toBe(body.length);
  expect(send.mock.calls[2]![0].input).toMatchObject({
    KeyMarker: entry.copy,
    VersionIdMarker: 'second',
  });
  expect(await bucket.get(entry)).toEqual(body);
  expect(send.mock.calls[3]![0].input.VersionId).toBe('first');
  send.mockResolvedValueOnce({ VersionId: 'null' });
  await expect(bucket.put(entry, body)).rejects.toThrow();
});

it.each([
  [7 * day - 1, true],
  [7 * day, false],
  [7 * day + 1, false],
])('reuses bucket copies at age %i only while younger than a week', async (age, reuse) => {
  const source = new FsStorage(await directory());
  await source.put(key, data);
  const entry = { ...codec.pack(key, data, new Date(time)).entry, versionId: 'v1' };
  const send = vi
    .fn()
    .mockResolvedValueOnce({
      ...versionPage,
      Versions: [{ Key: entry.copy, VersionId: 'v1', Size: data.length + 28 }],
    })
    .mockResolvedValue({ VersionId: 'v2' });
  const entries: Entry[] = [];
  await copyPass({
    source,
    sizes,
    copies: new Bucket({ send }, 'private'),
    codec,
    entries,
    signal,
    previous: [unfinished(stamp, 'bucket', [entry])],
    clock: () => new Date(time + age),
  });
  expect(entries[0]!.versionId).toBe(reuse ? 'v1' : 'v2');
  expect(send).toHaveBeenCalledTimes(reuse ? 1 : 2);
});

it('keeps the newest intact earlier copy of an active file that live storage does not list', async () => {
  const source = new FsStorage(await directory());
  const copies = new Local(await directory());
  const older = codec.pack(key, data, new Date(time - day));
  const newer = codec.pack(key, data, new Date(time));
  const removed = codec.pack('studios/s/logo/b.png', data, new Date(time));
  for (const { entry, body } of [older, newer, removed]) await copies.put(entry, body);
  const previous = [
    unfinished(stamp, 'local', [older.entry, removed.entry]),
    unfinished(stamp, 'local', [newer.entry]),
  ];
  const pass = (entries: Entry[], wanted?: Set<string>) =>
    copyPass({ source, sizes: new Map(), copies, codec, entries, signal, previous, wanted });
  const entries: Entry[] = [];
  expect(await pass(entries, new Set([key]))).toEqual([key]);
  expect(entries).toEqual([newer.entry]);
  // The second pass keeps it and names it again; a row that is gone is never carried.
  expect(await pass(entries, new Set([key]))).toEqual([key]);
  expect(entries).toEqual([newer.entry]);
  const none: Entry[] = [];
  expect(await pass(none, new Set())).toEqual([]);
  expect(none).toEqual([]);
});

it.each([
  [7 * day - 1, true],
  [7 * day, false],
])(
  'keeps a bucket copy of a missing live file at age %i only while reusable',
  async (age, kept) => {
    const source = new FsStorage(await directory());
    const entry = { ...codec.pack(key, data, new Date(time)).entry, versionId: 'v1' };
    const send = vi.fn().mockResolvedValueOnce({
      ...versionPage,
      Versions: [{ Key: entry.copy, VersionId: 'v1', Size: data.length + 28 }],
    });
    const entries: Entry[] = [];
    const carried = await copyPass({
      source,
      sizes: new Map(),
      copies: new Bucket({ send }, 'private'),
      codec,
      entries,
      wanted: new Set([key]),
      signal,
      previous: [unfinished(stamp, 'bucket', [entry])],
      clock: () => new Date(time + age),
    });
    expect(entries).toEqual(kept ? [entry] : []);
    expect(carried).toEqual(kept ? [key] : []);
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it('drops a carried local copy damaged between the passes instead of failing the set', async () => {
  const source = new FsStorage(await directory());
  const copies = new Local(await directory());
  const { entry, body } = codec.pack(key, data, new Date(time));
  body[0] = body[0]! ^ 1;
  await copies.put(entry, body);
  const pass = (wanted?: Set<string>) =>
    copyPass({ source, sizes: new Map(), copies, codec, entries, signal, previous: [], wanted });
  let entries = [entry];
  await expect(pass()).rejects.toThrow();
  entries = [entry];
  expect(await pass(new Set([key]))).toEqual([]);
  expect(entries).toEqual([]);
});

it('reserves the larger of two GiB and ten percent before the first write and checks again', async () => {
  const GiB = 1024 ** 3;
  expect(() => reserve({ bsize: GiB, bavail: 3, blocks: 10 }, GiB)).not.toThrow();
  expect(() => reserve({ bsize: GiB, bavail: 3, blocks: 10 }, GiB + 1)).toThrow(NoRoom);
  expect(() => reserve({ bsize: GiB, bavail: 10, blocks: 100 }, 1)).toThrow(NoRoom);
  const source = new FsStorage(await directory());
  const other = 'studios/s/logo/b.png';
  for (const k of [key, other]) await source.put(k, data);
  const free = vi.fn().mockResolvedValue({ bsize: 1, bavail: 2 * GiB + 40, blocks: 10 * GiB });
  const copies = new Local(await directory(), free);
  const entries: Entry[] = [];
  const pass = () =>
    copyPass({
      source,
      sizes: new Map([...sizes, [other, 12]]),
      copies,
      codec,
      entries,
      signal,
      previous: [],
    });
  await expect(pass()).rejects.toThrow(NoRoom);
  expect((await copies.inventory()).size).toBe(0);
  free
    .mockResolvedValueOnce({ bsize: GiB, bavail: 5, blocks: 10 })
    .mockResolvedValue({ bsize: GiB, bavail: 2, blocks: 10 });
  await expect(pass()).rejects.toThrow(NoRoom);
  expect(entries).toHaveLength(1);
  expect((await copies.inventory()).size).toBe(1);
});

it('retains old local copies named by kept and unfinished lists and removes only unreferenced ones', async () => {
  const source = new FsStorage(await directory());
  const copies = new Local(await directory());
  const entries: Entry[] = [];
  for (let i = 0; i < 3; i++) {
    const packed = codec.pack(key, data, new Date(time));
    await copies.put(packed.entry, packed.body);
    entries.push(packed.entry);
  }
  const kept = unfinished(stamp, 'local', [entries[0]!]);
  const partial = unfinished(stamp, 'local', [entries[1]!]);
  const reused: Entry[] = [];
  await copyPass({
    source,
    sizes,
    copies,
    codec,
    entries: reused,
    signal,
    previous: [kept],
    clock: () => new Date(time + 31 * day),
  });
  expect(reused).toEqual(kept.entries);
  expect(await copies.prune([kept, partial])).toBe(1);
  expect((await copies.inventory()).size).toBe(2);
  expect((await stat(join(copies.root, entries[0]!.copy.slice(6)))).mode & 0o777).toBe(0o600);
});

it('requires a second look after not_found and propagates other failures', async () => {
  const source = new FsStorage(await directory());
  const copies = new Local(await directory());
  const get = vi.spyOn(source, 'get').mockRejectedValue(new AppError('not_found'));
  const pass = () => copyPass({ source, sizes, copies, codec, entries: [], signal, previous: [] });
  await pass();
  await source.put(key, data);
  await expect(pass()).rejects.toThrow('not_found');
  get.mockRejectedValue(new Error('failed'));
  await expect(pass()).rejects.toThrow('failed');
});

it.each([true, false])(
  'replaces a same-size damaged local copy (encrypted %s)',
  async (encrypted) => {
    const format = encrypted ? codec : new Codec(Buffer.alloc(0));
    const source = new FsStorage(await directory());
    await source.put(key, data);
    const copies = new Local(await directory());
    const { entry, body } = format.pack(key, Buffer.from(data), new Date(time));
    body[0] = body[0]! ^ 1;
    await copies.put(entry, body);
    const entries: Entry[] = [];
    await copyPass({
      source,
      sizes,
      copies,
      codec: format,
      entries,
      signal,
      previous: [unfinished(stamp, 'local', [entry])],
    });
    expect(entries[0]!.copy).not.toBe(entry.copy);
    expect(format.unpack(entries[0]!, await copies.get(entries[0]!))).toEqual(data);
    const second = [entry];
    await copyPass({ source, sizes, copies, codec: format, entries: second, signal, previous: [] });
    expect(second).toHaveLength(1);
    expect(second[0]!.copy).not.toBe(entry.copy);
  },
);

it('skips damaged history during copy but never sweeps after an unreadable frame', async () => {
  const source = new FsStorage(await directory());
  await source.put(key, data);
  const copies = new Local(await directory());
  const entries: Entry[] = [];
  const wire = () => input(Readable.from([Buffer.from('0\n3\nbad4\ncut')]));
  const warn = vi.fn();
  const reader = await wire();
  await copyPass({
    source,
    sizes,
    copies,
    codec: reader.codec,
    entries,
    signal,
    previous: reader.lists(2, warn),
  });
  expect(warn).toHaveBeenCalledTimes(2);
  expect(entries).toHaveLength(1);
  await expect(copies.prune((await wire()).lists(2))).rejects.toThrow();
  expect((await copies.inventory()).size).toBe(1);
});

it('prunes mixed plain and encrypted survivors only after checking every stamp and kind', async () => {
  const copies = new Local(await directory());
  const secret = randomBytes(32);
  const empty = Buffer.alloc(0);
  const plain = new Codec(empty);
  const encrypted = new Codec(secret);
  const entries = [];
  for (const format of [plain, encrypted, plain]) {
    const { entry, body } = format.pack(key, data, new Date(time));
    await copies.put(entry, body);
    entries.push(entry);
  }
  const later = '20300102T000000Z';
  const kept = plain.encode({
    ...unfinished(stamp, 'local', [entries[0]!]),
    kind: 'manifest',
    dump: digest(data),
    journal: digest(empty),
    gone: 0,
  });
  const partial = encrypted.encode(unfinished(later, 'local', [entries[1]!]));
  const prune = async (name: string) => {
    const frames = [empty, empty, kept, secret, partial].flatMap((b) => [
      Buffer.from(b.length + '\n'),
      b,
    ]);
    const reader = await input(Readable.from(frames));
    return copies.prune(reader.survivors([stamp + '.list', name]));
  };
  for (const name of [stamp + '.unfinished.enc', later + '.list.enc', later + '.unfinished']) {
    await expect(prune(name)).rejects.toThrow(InvalidList);
    expect((await copies.inventory()).size).toBe(3);
  }
  expect(await prune(later + '.unfinished.enc')).toBe(1);
  expect([...(await copies.inventory()).keys()].sort()).toEqual(
    entries
      .slice(0, 2)
      .map((e) => e.copy)
      .sort(),
  );
});

it.each([
  {},
  { IsTruncated: false, Versions: [{ Key: 'copy', VersionId: 'v', Size: -1 }] },
  { IsTruncated: true, NextKeyMarker: 'copy' },
])('never treats a damaged version page as proof of absence %#', async (page) => {
  const send = vi
    .fn()
    .mockResolvedValueOnce({ ...versionPage, IsTruncated: undefined, ...page })
    .mockResolvedValue(versionPage);
  await expect(new Bucket({ send }, 'private').inventory()).rejects.toThrow();
});

it.each(['short', 'marker', 'wrong version', 'missing version', 'range'])(
  'rejects a %s versioned GET before decoding',
  async (mode) => {
    const { entry, body } = codec.pack(key, data, new Date(time));
    const send = vi.fn().mockResolvedValue({
      ...metadata,
      VersionId:
        mode === 'missing version' ? undefined : mode === 'wrong version' ? 'old' : 'pinned',
      ContentLength: body.length,
      ContentRange: mode === 'range' ? 'bytes 0-39/50' : undefined,
      DeleteMarker: mode === 'marker',
      Body: {
        destroy: vi.fn(),
        transformToByteArray: async () => (mode === 'short' ? body.subarray(1) : body),
      },
    });
    await expect(
      new Bucket({ send }, 'private').get({ ...entry, versionId: 'pinned' }),
    ).rejects.toThrow();
  },
);

it('refuses reuse when the listed backup version has the wrong size', async () => {
  const source = new FsStorage(await directory());
  const entry = { ...codec.pack(key, data, new Date(time)).entry, versionId: 'pinned' };
  const send = vi.fn().mockResolvedValueOnce({
    ...versionPage,
    Versions: [{ Key: entry.copy, VersionId: 'pinned', Size: 0 }],
  });
  await expect(
    copyPass({
      source,
      sizes,
      codec,
      entries: [],
      signal,
      copies: new Bucket({ send }, 'private'),
      previous: [unfinished(stamp, 'bucket', [entry])],
      clock: () => new Date(time),
    }),
  ).rejects.toThrow('S3 backup copy version');
  expect(send).toHaveBeenCalledTimes(1);
});

it('distinguishes an absent upload root from a vanished directory during a recursive walk', async () => {
  const config = { driver: 'fs' as const, dir: join(await directory(), 'uploads') };
  const source = storage(config);
  const list = () => sourceSizes(config, source, new Set([key]), signal);
  expect((await list()).sizes.size).toBe(0);
  await source.put(key, data, 'image/png');
  const missing = Object.assign(new Error(), { code: 'ENOENT', path: join(config.dir, 'gone') });
  vi.mocked(readdir).mockRejectedValueOnce(missing);
  await expect(list()).rejects.toBe(missing);
  expect((await list()).sizes).toEqual(sizes);
});

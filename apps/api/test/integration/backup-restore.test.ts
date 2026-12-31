import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from '@wp/config/paths';
import { testDatabaseUrl } from '@wp/config/runtime';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Codec, digest } from '../../src/modules/backup/format.js';
import { DeletionJournal } from '../../src/modules/privacy/journal.js';
import { Replay } from '../../src/modules/privacy/replay.js';
import { SiteMedia } from '../../src/modules/site/media.service.js';
import { BrandService } from '../../src/modules/studios/brand.service.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import { addHousehold, couple } from './fixtures.js';
import { startTestApp, type TestApp } from './harness.js';
import { studio } from './studio-fixtures.js';

let t: TestApp;
let storage: StorageProvider;
let root: string;
let dir: string;
const stamp = '20300101T000000Z';
const key = randomBytes(32);
const codec = new Codec(key);
const frame = (data: Buffer) => Buffer.concat([Buffer.from(data.length + '\n'), data]);

beforeAll(async () => {
  t = await startTestApp();
  storage = t.app.get<StorageProvider>(STORAGE);
  if (t.config.storage.driver !== 'fs') throw new Error();
  dir = t.config.storage.dir;
  root = await mkdtemp(join(tmpdir(), 'wp-replay-'));
});
afterAll(async () => {
  await t.close();
  await rm(root, { recursive: true, force: true });
});

function cli(command: string, args: string[] = [], list?: Buffer, tail = '', code = 0) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/api/src/modules/backup/files.cli.ts', command, ...args],
    {
      cwd: repoRoot(),
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: testDatabaseUrl(),
        STORAGE_DIR: dir,
        BACKUP_FILES_DIR: root,
      },
      input: Buffer.concat([frame(key), list ? frame(list) : Buffer.alloc(0), Buffer.from(tail)]),
      timeout: 30000,
    },
  );
  expect(result.status, result.stderr.toString()).toBe(code);
  // A set that names absent files is still written.
  if (code && !(command === 'finish' && code === 28)) expect(result.stdout.length).toBe(0);
  return result.stdout;
}

const copy = () => cli('copy', [stamp, String(Math.floor(Date.now() / 1000) + 100), '0']);
const hash = digest(Buffer.alloc(0)).sha256;
const finish = (list: Buffer, sql: string, code = 0) =>
  cli('finish', [stamp, '0', hash, '0', hash], list, sql, code);
async function table() {
  const rows = await t.db.storedFile.findMany({ where: { expiresAt: null, deletedAt: null } });
  return [
    'COPY public."StoredFile" (purpose,"storageKey","weddingId","studioId","expiresAt","deletedAt") FROM stdin;',
    ...rows.map((r) =>
      [r.purpose, r.storageKey, r.weddingId, r.studioId, null, null]
        .map((v) => v ?? '\\N')
        .join('\t'),
    ),
    '\\.',
    '',
  ].join('\n');
}

const picture = () =>
  sharp({ create: { width: 600, height: 400, channels: 3, background: '#997744' } })
    .jpeg()
    .toBuffer();

it('replays wedding, studio and guest erasure before restoring the surviving uploads', async () => {
  const gone = await couple(t, 'gone@example.test');
  const kept = await couple(t, 'kept@example.test');
  const owner = await studio(t);
  const household = await addHousehold(kept, {
    name: 'Test',
    guests: [{ firstName: 'A' }, { firstName: 'B' }],
    events: [kept.events.banquet],
  });
  const guestId = household.guests[0]!.id;
  const media = t.app.get(SiteMedia);
  const data = await picture();
  await media.store(gone.weddingId, 'site_photo', data);
  const keptPicture = await media.store(kept.weddingId, 'ai_image', data);
  const user = await t.db.user.findUniqueOrThrow({ where: { id: owner.userId } });
  await t.app.get(BrandService).setLogo(owner.studioId, user, data);
  const exportKey = `weddings/${kept.weddingId}/exports/guest.csv`;
  await storage.put(exportKey, data, 'text/csv');
  const file = await t.db.storedFile.create({
    data: {
      purpose: 'export',
      weddingId: kept.weddingId,
      storageKey: exportKey,
      mimeType: 'text/csv',
      sizeBytes: data.length,
    },
  });
  await t.db.exportJob.create({
    data: { weddingId: kept.weddingId, status: 'done', kind: 'kitchen_csv', fileId: file.id },
  });
  const manifest = finish(copy(), await table());
  expect(codec.decode(manifest).count).toBe(9);
  for (const k of await storage.list()) await storage.delete(k);

  // Only the external journal knows about these requests at the time of replay.
  const at = new Date();
  await t.db.deletionRequest.createMany({
    data: [
      { kind: 'wedding', weddingId: gone.weddingId, executeAt: at, executedAt: at },
      { kind: 'studio', studioId: owner.studioId, executeAt: at, executedAt: at },
      { kind: 'guest', weddingId: kept.weddingId, guestId, executeAt: at, executedAt: at },
    ],
  });
  await t.app.get(DeletionJournal).sync();
  await t.db.deletionRequest.deleteMany();
  expect((await t.app.get(Replay).run()).executed).toBe(3);
  cli('restore', [stamp], manifest);
  expect(await t.db.wedding.count({ where: { id: gone.weddingId } })).toBe(0);
  expect(await t.db.studio.count({ where: { id: owner.studioId } })).toBe(0);
  expect(await t.db.guest.count({ where: { id: guestId } })).toBe(0);
  expect(await t.db.guest.count({ where: { id: household.guests[1]!.id } })).toBe(1);
  const uploads = (await storage.list()).filter((k) => !k.startsWith('journal/'));
  expect(uploads).toHaveLength(4);
  expect(uploads.every((k) => k.includes(keptPicture.id))).toBe(true);
  expect(await storage.exists(exportKey)).toBe(false);
  cli('recover');
  await media.retire(keptPicture);
}, 60000);

it('counts a vanished row only when no longer active and recovers either live state after interruption', async () => {
  const { weddingId } = await couple(t, 'swap@example.test');
  const media = t.app.get(SiteMedia);
  const pictureRow = await media.store(weddingId, 'site_photo', await picture());
  const sql = await table();
  const full = copy();
  const keys = codec.decode(full).entries.map((e) => e.key);
  const avif = pictureRow.storageKey.replace('webp', 'avif');
  await storage.delete(avif);
  const missing = copy();
  expect(codec.decode(finish(missing, sql, 28))).toMatchObject({ gone: 0, absent: [avif] });
  await media.retire(pictureRow);
  expect(codec.decode(finish(missing, sql))).toMatchObject({ gone: 1 });
  const manifest = finish(full, sql);
  for (const k of keys) await storage.delete(k);
  const activate = () =>
    t.db.storedFile.update({ where: { id: pictureRow.id }, data: { deletedAt: null } });
  await activate();
  const unrelated = `weddings/${weddingId}/site/later/480.webp`;
  await storage.put(unrelated, randomBytes(10), 'image/webp');
  cli('restore', [stamp], manifest);
  const log = join(root, 'restore.log');
  expect((await readFile(log, 'utf8')).trim().split('\n').sort()).toEqual(keys.sort());
  // Before swap the live database has retired the picture. After swap it still names it.
  await media.retire(pictureRow);
  cli('recover');
  expect(await storage.list(`weddings/${weddingId}`)).toEqual([unrelated]);
  await activate();
  cli('restore', [stamp], manifest);
  cli('recover');
  expect((await storage.list(`weddings/${weddingId}`)).sort()).toEqual([...keys, unrelated].sort());
  await expect(readFile(log)).rejects.toMatchObject({ code: 'ENOENT' });
}, 60000);

it('expires only missing completed print exports and preserves earlier expiry and data_removed', async () => {
  const { weddingId } = await couple(t, 'print@example.test');
  const now = new Date();
  const earlier = new Date(+now - 1000);
  const later = new Date(+now + 100000);
  const job = async (name: string, expiresAt: Date, errorCode?: string) => {
    const storageKey = `weddings/${weddingId}/exports/${name}.csv`;
    const file = await t.db.storedFile.create({
      data: {
        weddingId,
        storageKey,
        purpose: 'export',
        sizeBytes: 10,
        mimeType: 'text/csv',
        expiresAt,
      },
    });
    return t.db.exportJob.create({
      data: {
        weddingId,
        fileId: file.id,
        kind: 'kitchen_csv',
        status: 'done',
        expiresAt,
        errorCode,
      },
      include: { file: true },
    });
  };
  const missing = await job('missing', later);
  const removed = await job('removed', earlier, 'data_removed');
  const present = await job('present', later);
  const streamed = await t.db.exportJob.create({
    data: { weddingId, kind: 'guests_csv', status: 'done' },
  });
  const noFile = await t.db.exportJob.create({
    data: { weddingId, kind: 'timeline', status: 'done' },
  });
  await storage.put(present.file!.storageKey, randomBytes(10), 'text/csv');
  const manifest = finish(copy(), await table());
  cli('restore', [stamp, '--rehearsal'], manifest);
  const read = (id: string) =>
    t.db.exportJob.findUniqueOrThrow({ where: { id }, include: { file: true } });
  expect(await read(missing.id)).toEqual(missing);
  cli('restore', [stamp], manifest);
  const expired = await read(missing.id);
  expect(expired.expiresAt!.getTime()).toBeGreaterThanOrEqual(+now);
  expect(expired.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now());
  expect(expired.file!.expiresAt).toEqual(expired.expiresAt);
  expect(await read(removed.id)).toEqual(removed);
  expect(await read(present.id)).toEqual(present);
  expect(await read(streamed.id)).toMatchObject({ expiresAt: null });
  expect(await read(noFile.id)).toMatchObject({ expiresAt: expired.expiresAt });
  cli('recover');
  const legacy = await job('legacy', later);
  cli('expire');
  const expiredLegacy = await read(legacy.id);
  expect(expiredLegacy.expiresAt!.getTime()).toBeLessThanOrEqual(Date.now());
  expect(expiredLegacy.file!.expiresAt).toEqual(expiredLegacy.expiresAt);
  expect(await read(present.id)).toEqual(present);
});

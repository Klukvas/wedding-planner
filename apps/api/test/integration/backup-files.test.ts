import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
} from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { buffer } from 'node:stream/consumers';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectRetentionCommand,
  PutObjectLockConfigurationCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { repoRoot } from '@wp/config/paths';
import { testDatabaseUrl, testRedisUrl } from '@wp/config/runtime';
import { createDb, type Db } from '@wp/db';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { Codec, digest } from '../../src/modules/backup/format.js';
import { ContractsService } from '../../src/modules/budget/contracts.service.js';
import { DeletionJournal, JOURNAL_KEY, parseJournal } from '../../src/modules/privacy/journal.js';
import { Replay, StorageUnconfirmed } from '../../src/modules/privacy/replay.js';
import { SiteMedia } from '../../src/modules/site/media.service.js';
import { BrandService } from '../../src/modules/studios/brand.service.js';
import { S3Storage } from '../../src/providers/storage/s3.js';
import {
  STORAGE,
  StorageConflict,
  type StorageProvider,
} from '../../src/providers/storage/storage.js';
import { couple } from './fixtures.js';
import { buyFull } from './floor-fixtures.js';
import { startTestApp, type TestApp } from './harness.js';
import { studio } from './studio-fixtures.js';

const key = Buffer.concat([randomBytes(32), Buffer.from([0, 255, 10])]);
const codec = new Codec(key);
const stamp = '20300101T000000Z.123456789';
const frame = (b: Buffer) => Buffer.concat([Buffer.from(String(b.length) + '\n'), b]);
const deadline = () => String(Math.floor(Date.now() / 1000) + 180);
const facts = (b: Buffer) => [String(b.length), digest(b).sha256];
let t: TestApp;
let root: string;
let env: Record<string, string>;
let stderr = '';

async function start(settings: Record<string, string> = {}) {
  root = await mkdtemp(join(tmpdir(), 'wp-backup-'));
  t = await startTestApp({ env: settings });
  env = {
    NODE_ENV: 'test',
    WP_SKIP_DOTENV: '1',
    DATABASE_URL: testDatabaseUrl(),
    STORAGE_DIR: t.config.storage.driver === 'fs' ? t.config.storage.dir : '',
    BACKUP_FILES_DIR: root,
    ...settings,
  };
  return t.app.get<StorageProvider>(STORAGE);
}
afterEach(async () => {
  await t?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

function cli(args: string[], lists: Buffer[] = [], tail = Buffer.alloc(0), code = 0, secret = key) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/api/src/modules/backup/files.cli.ts', ...args],
    {
      cwd: repoRoot(),
      env,
      input:
        args[1] === '--plan' ? tail : Buffer.concat([frame(secret), ...lists.map(frame), tail]),
      timeout: 30000,
    },
  );
  stderr = result.stderr.toString();
  expect(result.status, stderr).toBe(code);
  for (const line of stderr.trim().split('\n').filter(Boolean)) {
    expect(line).toMatch(
      /^(\{"[a-z]+":\d+(,"[a-z]+":\d+)*\}|(Absent from live storage|Missing live file, kept its earlier copy): (weddings|studios)\/[\w./-]+|And \d+ more)$/,
    );
  }
  if (args[0] === 'check' && args[1] === '--live') expect(result.stdout.length).toBeGreaterThan(0);
  else if (!['copy', 'finish', 'capabilities'].includes(args[0]!) && args[1] !== '--plan')
    expect(result.stdout.length).toBe(0);
  return result.stdout;
}

async function archive() {
  // Use the test server's own tools: newer pg_restore can emit SETs an older server rejects.
  const container = process.env.TEST_BACKUP_PG_CONTAINER;
  if (container) {
    const url = new URL(testDatabaseUrl());
    const pg = (command: string, args: string[], input?: Buffer) =>
      execFileSync(
        'docker',
        ['exec', '-i', container, command, '-U', decodeURIComponent(url.username), ...args],
        { input, maxBuffer: 16 * 1024 * 1024 },
      );
    const dump = pg('pg_dump', ['-Fc', url.pathname.slice(1)]);
    const sql = pg('pg_restore', ['--data-only', '--table=StoredFile', '-f', '-'], dump);
    return { dump, sql, pg };
  }
  const rows = await t.db.storedFile.findMany();
  const sql = Buffer.from(
    [
      'COPY public."StoredFile" ("storageKey", purpose, "studioId", "weddingId", "deletedAt", "expiresAt") FROM stdin;',
      ...rows.map((r) =>
        [r.storageKey, r.purpose, r.studioId, r.weddingId, r.deletedAt, r.expiresAt]
          .map((v) => v ?? '\\N')
          .join('\t'),
      ),
      '\\.',
      '',
    ].join('\n'),
  );
  return { dump: sql, sql, pg: undefined };
}

async function hashes(storage: StorageProvider) {
  const result = new Map<string, string>();
  for (const k of await storage.list()) result.set(k, digest(await storage.get(k)).sha256);
  return result;
}

async function uploads() {
  const f = await couple(t, 'backup@example.test');
  await buyFull(t, f.weddingId, f.userId);
  const image = await sharp({
    create: { width: 600, height: 300, channels: 3, background: '#668899' },
  })
    .jpeg()
    .toBuffer();
  const media = t.app.get(SiteMedia);
  const retired = await media.store(f.weddingId, 'site_photo', image);
  await media.retire(retired);
  const picture = await media.store(f.weddingId, 'site_photo', image);
  const owner = await studio(t);
  const user = await t.db.user.findUniqueOrThrow({ where: { id: owner.userId } });
  const brand = t.app.get(BrandService);
  await brand.setLogo(owner.studioId, user, image);
  await brand.setLogo(owner.studioId, user, image);
  const vendor = await t.db.vendor.create({ data: { weddingId: f.weddingId, name: 'Test' } });
  const contracts = t.app.get(ContractsService);
  const caller = {
    context: { wedding: { id: f.weddingId } },
    session: { user: { id: f.userId, name: 'Test' } },
  } as Parameters<ContractsService['replace']>[0];
  for (const suffix of ['old', 'new'])
    await contracts.replace(caller, vendor.id, {
      data: Buffer.from(`%PDF-1.7\n${suffix}\n%%EOF\n`),
      name: 'test.pdf',
    });
  return { f, picture, retired, image, media };
}

async function emptyBackup(storage: StorageProvider) {
  const id = '20291231T000000Z';
  expect(await storage.list()).toEqual([]);
  const first = cli(['copy', id, deadline(), '0']);
  const { dump, sql } = await archive();
  const journal = Buffer.alloc(0);
  const second = cli(['copy', id, deadline(), '1', '--second'], [first]);
  const manifest = cli(['finish', id, ...facts(dump), ...facts(journal)], [second], sql);
  expect(codec.decode(manifest)).toMatchObject({
    kind: 'manifest',
    count: 0,
    bytes: 0,
    gone: 0,
    entries: [],
    journal: digest(journal),
  });
  cli(['check', id, ...facts(dump), id, ...facts(journal)], [manifest]);
  cli(['restore', id, '--rehearsal'], [manifest]);
  cli(['restore', id], [manifest]);
  cli(['recover']);
  expect(await storage.list()).toEqual([]);
  return manifest;
}

it('backs up a new volume before and after the empty upload directory is created', async () => {
  const storage = await start();
  const dir = env.STORAGE_DIR!;
  await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  await emptyBackup(storage);
  await symlink(join(root, 'unreachable'), dir);
  cli(['copy', stamp, deadline(), '0'], [], Buffer.alloc(0), 20);
  await rm(dir);
  await mkdir(dir);
  await emptyBackup(storage);
}, 60000);

it('runs both S3 file passes and checks the running exporter’s rows before day contacts', async () => {
  await start();
  const scratch = 'wp_legacy_' + randomUUID().replaceAll('-', '');
  const url = new URL(testDatabaseUrl());
  url.pathname = '/' + scratch;
  const dbDir = join(repoRoot(), 'packages/db');
  const migrations = join(dbDir, 'prisma/migrations');
  const names = (await readdir(migrations))
    .filter((name) => /^\d{14}_/.test(name) && name < '20261228010000_day_contacts')
    .sort();
  const sql = await Promise.all(
    names.map((name) => readFile(join(migrations, name, 'migration.sql'), 'utf8')),
  );
  await t.db.$executeRawUnsafe('CREATE DATABASE ' + scratch);
  const legacy = createDb({ url: url.href });
  const requests: string[] = [];
  let stored = '';
  const server = createServer((req, res) => {
    const list = req.url!.includes('list-type');
    requests.push(req.method + (list ? ' list' : ' journal'));
    res.end(
      list ? '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' : stored,
    );
  });
  try {
    execFileSync(join(dbDir, 'node_modules/.bin/prisma'), ['db', 'execute', '--stdin'], {
      cwd: dbDir,
      env: { ...process.env, DATABASE_URL: url.href, WP_SKIP_DOTENV: '1' },
      input: sql.join('\n'),
      stdio: 'pipe',
    });
    await legacy.$executeRaw`INSERT INTO "DeletionRequest" ("id", "kind", "weddingId", "executeAt", "executedAt")
      VALUES ('a', 'wedding', 'w', now(), now())`;
    const [{ row }] = await legacy.$queryRaw<
      [{ row: object }]
    >`SELECT row_to_json(d) AS row FROM "DeletionRequest" d`;
    expect(row).not.toHaveProperty('dayContactId');
    stored = JSON.stringify(row) + '\n';
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const run = async (args: string[], frames: Buffer[]) => {
      const result = promisify(execFile)(
        process.execPath,
        ['--import', 'tsx', 'apps/api/src/modules/backup/files.cli.ts', ...args],
        {
          cwd: repoRoot(),
          timeout: 15000,
          encoding: 'buffer',
          env: {
            ...env,
            DATABASE_URL: url.href,
            TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json',
            STORAGE_DRIVER: 's3',
            S3_BUCKET: 'live',
            S3_ACCESS_KEY_ID: 'test',
            S3_SECRET_ACCESS_KEY: 'test',
            S3_ENDPOINT: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
          },
        },
      );
      result.child.stdin!.end(Buffer.concat(frames.map(frame)));
      return (await result).stdout;
    };
    const first = await run(['copy', stamp, deadline(), '0'], [key]);
    await run(['probe', '--export'], [Buffer.alloc(0), Buffer.from(stored)]);
    await run(['verify-replay'], [Buffer.alloc(0), Buffer.from(stored)]);
    const second = await run(['copy', stamp, deadline(), '1', '--second'], [key, first]);
    expect(codec.decode(second)).toMatchObject({ count: 0, kind: 'unfinished' });
    expect(requests).toEqual(['GET list', 'GET journal', 'GET list']);
  } finally {
    server.closeAllConnections();
    server.close();
    await legacy.$disconnect();
    await t.db.$executeRawUnsafe('DROP DATABASE ' + scratch);
  }
}, 60000);

type Answer = 'complete' | 'not found' | 'empty';

async function journalServer() {
  let stored: Buffer | undefined;
  let version = 0;
  let checked = false;
  let next: Answer = 'complete';
  const refuse = (res: ServerResponse) => {
    res.writeHead(412);
    res.end('<Error><Code>PreconditionFailed</Code></Error>');
  };
  const server = createServer(async (req, res) => {
    const body = await buffer(req);
    if (req.url!.includes('list-type')) {
      res.end('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
    } else if (req.url!.includes('journal/conditional-check')) {
      if (checked) return refuse(res);
      checked = true;
      res.end();
    } else if (!req.url!.includes(JOURNAL_KEY)) {
      res.end(); // CreateBucket
    } else if (req.method === 'PUT') {
      const match = req.headers['if-match'];
      if (
        stored ? req.headers['if-none-match'] === '*' || (match && match !== `"${version}"`) : match
      )
        return refuse(res);
      stored = body;
      version += 1;
      res.writeHead(200, { etag: `"${version}"` });
      res.end();
    } else {
      const answer = next;
      next = 'complete';
      if (!stored || answer === 'not found') {
        res.writeHead(404);
        res.end('<Error><Code>NoSuchKey</Code></Error>');
      } else {
        res.writeHead(200, { etag: `"${version}"` });
        res.end(answer === 'empty' ? '' : stored);
      }
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    settings: {
      STORAGE_DRIVER: 's3',
      S3_BUCKET: 'live',
      S3_ACCESS_KEY_ID: 'test',
      S3_SECRET_ACCESS_KEY: 'test',
      S3_ENDPOINT: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    },
    once(answer: Answer) {
      next = answer;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

// Run the exporter with the same decorator metadata as the test application.
async function exportJournal() {
  const argv = process.argv;
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  try {
    vi.resetModules();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.stubEnv('REDIS_URL', testRedisUrl());
    process.argv = [process.execPath, 'journal.cli.js', 'export'];
    await import('../../src/modules/privacy/journal.cli.js');
    expect(stdout).toHaveBeenCalledTimes(1);
    return Buffer.from(String(stdout.mock.calls[0]![0]));
  } finally {
    process.argv = argv;
    stdout.mockRestore();
    vi.unstubAllEnvs();
  }
}

it.each(['complete', 'empty', 'not found'] as const)(
  'compares backup and replay with the snapshot after a %s S3 response during export sync',
  async (answer) => {
    const server = await journalServer();
    try {
      const storage = await start(server.settings);
      env.TSX_TSCONFIG_PATH = 'apps/api/tsconfig.json';
      const { weddingId } = await couple(t, 'snapshot@example.test');
      const at = new Date();
      const request = { kind: 'wedding' as const, executeAt: at, executedAt: at };
      const first = await t.db.deletionRequest.create({ data: { ...request, weddingId } });
      const journal = t.app.get(DeletionJournal);
      await journal.sync();
      await t.db.deletionRequest.delete({ where: { id: first.id } });
      const other = await t.db.deletionRequest.create({ data: { ...request, weddingId: 'other' } });
      const original = await storage.get(JOURNAL_KEY);
      const probe = async (args: string[], frames: Buffer[] = [], code = 0) => {
        const run = promisify(execFile)(
          process.execPath,
          ['--import', 'tsx', 'apps/api/src/modules/backup/files.cli.ts', 'probe', ...args],
          { cwd: repoRoot(), env, encoding: 'buffer', timeout: 15000 },
        );
        run.child.stdin!.end(Buffer.concat(frames.map(frame)));
        const result = await run.then(
          ({ stdout }) => ({ code: 0, stdout }),
          (error: { code: number; stdout: Buffer }) => error,
        );
        expect(result.code).toBe(code);
        return result.stdout;
      };
      const snapshot = await probe(['--snapshot']);
      expect(snapshot).toEqual(original);
      const before = await probe(['--backup']);
      expect(before).toEqual(original);
      server.once(answer);
      if (answer === 'empty') {
        // A read that is not whole stops the export before anything is written.
        await expect(exportJournal()).rejects.toThrow();
        expect(await storage.get(JOURNAL_KEY)).toEqual(original);
        return;
      }
      // A missing answer for a stored journal ends in a refused create and a second read.
      const exported = await exportJournal();
      const ids = (data: Buffer) =>
        parseJournal(data.toString())
          .map((row) => row.id)
          .sort();
      const both = [first.id, other.id].sort();
      expect(ids(exported)).toEqual(both);
      expect(await storage.get(JOURNAL_KEY)).toEqual(exported);
      const empty = Buffer.alloc(0);
      const union = await probe(['--export', '--backup'], [empty, before, exported]);
      expect(union).toEqual(empty);

      await probe(['--export'], [empty, exported]);
      const verified = cli(
        ['check', '--live', '--snapshot'],
        [empty, snapshot, exported],
        empty,
        0,
        empty,
      );
      expect(ids(verified)).toEqual(both);
      await journal.merge(parseJournal(verified.toString()));
      expect(ids(await storage.get(JOURNAL_KEY))).toEqual(both);
      expect((await t.app.get(Replay).run()).executed).toBe(2);
      cli(['verify-replay'], [verified], empty, 0, empty);
      expect(await t.db.wedding.count({ where: { id: weddingId } })).toBe(0);
      expect(ids(await storage.get(JOURNAL_KEY))).toEqual(both);
    } finally {
      server.close();
    }
  },
);

for (const driver of ['fs', 's3']) {
  it.each(['complete', 'not found', 'empty'] as const)(
    'compares the verified input after a %s journal response at the replay read on ' + driver,
    async (answer) => {
      const server = driver === 's3' ? await journalServer() : undefined;
      try {
        const storage = await start(server?.settings);
        env.TSX_TSCONFIG_PATH = 'apps/api/tsconfig.json';
        const { weddingId } = await couple(t, 'replay@example.test');
        const at = new Date();
        const entry = {
          id: randomUUID(),
          kind: 'wedding',
          weddingId,
          requestedAt: at,
          executeAt: at,
          executedAt: at,
        };
        const empty = Buffer.alloc(0);
        const verified = cli(
          ['check', '--live'],
          [empty, Buffer.from(JSON.stringify(entry))],
          empty,
          0,
          empty,
        );
        expect(verified.toString()).toBe(JSON.stringify(entry) + '\n');
        const journal = t.app.get(DeletionJournal);
        await journal.merge(parseJournal(verified.toString()));
        expect(await journal.read()).toMatchObject([entry]);

        // Change only the replay read. Sync reads the ordinary object.
        const kept = await storage.get(JOURNAL_KEY);
        if (server) server.once(answer);
        else if (answer === 'empty') await storage.put(JOURNAL_KEY, empty, 'application/x-ndjson');
        else if (answer === 'not found')
          vi.spyOn(storage, 'readVersioned').mockResolvedValueOnce(null);
        const complete = answer === 'complete';
        if (answer === 'empty') {
          // A read that is not whole stops the replay at once.
          await expect(t.app.get(Replay).run()).rejects.toThrow();
          if (!server) await storage.put(JOURNAL_KEY, kept, 'application/x-ndjson');
        } else expect((await t.app.get(Replay).run()).executed).toBe(complete ? 1 : 0);
        expect(await journal.read()).toMatchObject([entry]);
        expect(await t.db.wedding.count({ where: { id: weddingId } })).toBe(complete ? 0 : 1);
        cli(['verify-replay'], [verified], empty, complete ? 0 : 23, empty);
        if (!complete) {
          expect((await t.app.get(Replay).run()).executed).toBe(1);
          cli(['verify-replay'], [verified], empty, 0, empty);
        }
      } finally {
        vi.restoreAllMocks();
        server?.close();
      }
    },
  );
}

it.each([true, false])(
  'checks replay with unconfirmed cleanup (journal match %s)',
  async (match) => {
    const storage = await start();
    env.TSX_TSCONFIG_PATH = 'apps/api/tsconfig.json';
    const at = new Date();
    const request = { kind: 'wedding' as const, executeAt: at, executedAt: at };
    // A separate request in the copy always requires storage cleanup.
    await t.db.deletionRequest.create({ data: { ...request, weddingId: 'other' } });
    const verified = Buffer.from(
      JSON.stringify({
        ...request,
        id: randomUUID(),
        weddingId: 'target',
        requestedAt: at,
      }) + '\n',
    );
    await t.app.get(DeletionJournal).merge(parseJournal(verified.toString()));
    if (!match) vi.spyOn(storage, 'readVersioned').mockResolvedValueOnce(null);
    vi.spyOn(storage, 'deletePrefix').mockRejectedValue(new Error('unconfirmed'));
    try {
      await expect(t.app.get(Replay).run()).rejects.toThrow(StorageUnconfirmed);
      cli(['verify-replay'], [verified], Buffer.alloc(0), match ? 0 : 23, Buffer.alloc(0));
      if (!match) {
        await expect(t.app.get(Replay).run()).rejects.toThrow(StorageUnconfirmed);
        cli(['verify-replay'], [verified], Buffer.alloc(0), 0, Buffer.alloc(0));
      }
    } finally {
      vi.restoreAllMocks();
    }
  },
);

async function roundTrip(
  storage: StorageProvider,
  hide?: (copy: string, versionId: string) => Promise<void>,
) {
  const empty = await emptyBackup(storage);
  const { f, picture, retired, image, media } = await uploads();
  const first = cli(['copy', stamp, deadline(), '1'], [empty]);
  expect(codec.decode(first).count).toBe(6);
  const fresh = cli(['copy', stamp, deadline(), '1'], [first.subarray(1)], Buffer.alloc(0), 24);
  expect(codec.decode(fresh).count).toBe(6);
  expect(codec.decode(fresh).entries[0]!.copy).not.toBe(codec.decode(first).entries[0]!.copy);
  const reused = cli(['copy', stamp, deadline(), '1'], [first]);
  expect(codec.decode(reused).entries).toEqual(codec.decode(first).entries);
  await media.store(f.weddingId, 'ai_image', image);
  const { dump, sql, pg } = await archive();
  const original = await hashes(storage);
  await media.retire(picture);
  await storage.deletePrefix(picture.storageKey.slice(0, picture.storageKey.lastIndexOf('/')));
  const second = cli(['copy', stamp, deadline(), '1', '--second'], [first]);
  const journal = Buffer.alloc(0);
  const manifest = cli(['finish', stamp, ...facts(dump), ...facts(journal)], [second], sql);
  const list = codec.decode(manifest);
  expect(list).toMatchObject({ kind: 'manifest', count: 10, gone: 0 });
  expect(list.entries.some((e) => e.key.includes(retired.id))).toBe(false);
  expect(list.entries.filter((e) => e.key.includes(picture.id))).toHaveLength(4);
  expect(list.entries.filter((e) => e.key.includes(picture.id))).toEqual(
    codec.decode(first).entries.filter((e) => e.key.includes(picture.id)),
  );
  const one = list.entries[0]!;
  if (hide) await hide(one.copy, one.versionId!);
  const check = ['check', stamp, ...facts(dump), stamp, ...facts(journal)];
  cli(check, [manifest]);
  cli(check, [manifest], Buffer.alloc(0), 23, randomBytes(32));
  cli(check, [second], Buffer.alloc(0), 23);

  for (const k of await storage.list()) await storage.delete(k);
  expect(await storage.list()).toEqual([]);
  const expected = new Map(list.entries.map((e) => [e.key, original.get(e.key)]));
  if (pg) {
    // The old database retired the picture. The database loaded from the archive still names it.
    const scratch = 'wp_files_' + randomUUID().replaceAll('-', '');
    const target = new URL(testDatabaseUrl());
    target.pathname = '/' + scratch;
    await t.db.$executeRawUnsafe('CREATE DATABASE ' + scratch);
    try {
      pg('pg_restore', ['--exit-on-error', '-d', scratch], dump);
      env.DATABASE_URL = target.href;
      cli(['restore', stamp], [manifest]);
      expect(await hashes(storage)).toEqual(expected);
      env.DATABASE_URL = testDatabaseUrl();
      cli(['recover']);
      expect(await hashes(storage)).toEqual(
        new Map([...expected].filter(([k]) => !k.includes(picture.id))),
      );
      env.DATABASE_URL = target.href;
      cli(['restore', stamp], [manifest]);
      cli(['recover']);
    } finally {
      env.DATABASE_URL = testDatabaseUrl();
      await t.db.$executeRawUnsafe('DROP DATABASE ' + scratch);
    }
  } else {
    await t.db.storedFile.update({ where: { id: picture.id }, data: { deletedAt: null } });
    cli(['restore', stamp], [manifest]);
    cli(['recover']);
  }
  expect(await hashes(storage)).toEqual(expected);

  const later = await media.store(f.weddingId, 'site_photo', image);
  await storage.put(one.key, randomBytes(50), 'application/octet-stream');
  const before = await hashes(storage);
  cli(['restore', stamp, '--rehearsal'], [manifest]);
  expect(await hashes(storage)).toEqual(before);
  cli(['restore', stamp], [manifest]);
  expect(await hashes(storage)).toEqual(before);
  expect(before.has(later.storageKey)).toBe(true);
  cli(['recover']);

  if (!hide) {
    const path = join(root, one.copy.slice(6));
    cli(
      ['prune', '2', stamp + '.list.enc', stamp + '.unfinished.enc'],
      [key, manifest, key, second.subarray(1)],
      Buffer.alloc(0),
      23,
      Buffer.alloc(0),
    );
    cli(check, [manifest]);
    await truncate(path, 1);
    cli([...check, '--allow-missing-files'], [manifest], Buffer.alloc(0), 20);
    await rm(path);
    cli(check, [manifest], Buffer.alloc(0), 20);
    cli([...check, '--allow-missing-files'], [manifest]);
    cli(['prune', '1', stamp + '.list.enc'], [key, manifest], Buffer.alloc(0), 0, Buffer.alloc(0));
  } else expect(await readdir(root)).toEqual([]);
}

// One file lost from live storage keeps its earlier copy; one never copied is named in the set.
async function missingFiles(storage: StorageProvider) {
  const empty = await emptyBackup(storage);
  const { f, picture, image, media } = await uploads();
  const first = cli(['copy', stamp, deadline(), '1'], [empty]);
  const avif = picture.storageKey.replace(/webp$/, 'avif');
  const earlier = codec.decode(first).entries.find((e) => e.key === avif)!;
  const saved = await storage.get(avif);
  await storage.delete(avif);
  const fresh = await media.store(f.weddingId, 'site_photo', image);
  const lost = fresh.storageKey.replace(/webp$/, 'avif');
  await storage.delete(lost);
  const carried = cli(['copy', stamp, deadline(), '1'], [first], Buffer.alloc(0), 28);
  expect(stderr).toContain('Missing live file, kept its earlier copy: ' + avif + '\n');
  expect(codec.decode(carried).entries).toContainEqual(earlier);
  const { dump, sql } = await archive();
  const second = cli(['copy', stamp, deadline(), '1', '--second'], [carried], Buffer.alloc(0), 28);
  const journal = Buffer.alloc(0);
  const finish = ['finish', stamp, ...facts(dump), ...facts(journal)];
  const manifest = cli(finish, [second], sql, 28);
  expect(stderr).toContain('Absent from live storage: ' + lost + '\n');
  const list = codec.decode(manifest);
  expect(list).toMatchObject({ kind: 'manifest', gone: 0, absent: [lost] });
  expect(list.entries).toContainEqual(earlier);
  expect(list.entries.some((e) => e.key === fresh.storageKey)).toBe(true);
  const check = ['check', stamp, ...facts(dump), stamp, ...facts(journal)];
  cli(check, [manifest], Buffer.alloc(0), 20);
  expect(stderr).toContain('Absent from live storage: ' + lost + '\n');
  cli([...check, '--allow-missing-files'], [manifest]);
  if (list.location === 'local') {
    // A set that also lost a copy still names its absent files.
    const path = join(root, earlier.copy.slice(6));
    await rename(path, path + '.aside');
    cli(check, [manifest], Buffer.alloc(0), 20);
    expect(stderr).toContain('"missing":1');
    expect(stderr).toContain('Absent from live storage: ' + lost + '\n');
    await rename(path + '.aside', path);
    cli([...check, '--allow-missing-files'], [manifest]);
  }
  cli(['restore', stamp, '--rehearsal'], [manifest], Buffer.alloc(0), 20);
  cli(['restore', stamp, '--rehearsal', '--allow-missing-files'], [manifest]);
  expect(stderr).toContain('"absent":1');

  // Settled in the application: the photo is removed, the other is uploaded again.
  await media.remove(fresh);
  await storage.put(avif, saved, 'image/avif');
  const whole = cli(['copy', stamp, deadline(), '1'], [manifest]);
  const { dump: after, sql: rows } = await archive();
  const last = cli(['copy', stamp, deadline(), '1', '--second'], [whole]);
  const settled = codec.decode(
    cli(['finish', stamp, ...facts(after), ...facts(journal)], [last], rows),
  );
  expect(settled).not.toHaveProperty('absent');
  expect(settled.entries.some((e) => e.key.includes(fresh.id))).toBe(false);
}

it('names missing live files, keeps earlier copies and restores only with the flag', async () => {
  await missingFiles(await start());
}, 90000);

it('backs up two live passes, restores the dump selection and preserves newer files', async () => {
  const storage = await start();
  expect(cli(['capabilities']).toString()).toBe('1\n');
  const plan = Buffer.from(
    'set 20291201T000000Z\nset 20291202T000000Z\npair 20291203T000000Z\nother 20300101T000000Z\n',
  );
  expect(
    cli(
      ['prune', '--plan', String(Date.parse('2030-01-31T00:00:00Z') / 1000)],
      [],
      plan,
      0,
      Buffer.alloc(0),
    ).toString(),
  ).toBe('0111\n');
  const partial = cli(['copy', stamp, '1', '0'], [], Buffer.alloc(0), 22);
  expect(codec.decode(partial).kind).toBe('unfinished');
  await roundTrip(storage);
}, 90000);

const {
  TEST_S3_ENDPOINT: endpoint,
  TEST_S3_ACCESS_KEY_ID: accessKeyId,
  TEST_S3_SECRET_ACCESS_KEY: secretAccessKey,
} = process.env;
it.skipIf(!endpoint || !accessKeyId || !secretAccessKey)(
  'uses locked versions on a disposable MinIO even behind a delete marker',
  async () => {
    const client = new S3Client({
      region: 'us-east-1',
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! },
    });
    const source = randomUUID();
    const Bucket = randomUUID();
    try {
      await client.send(new CreateBucketCommand({ Bucket: source }));
      await client.send(new CreateBucketCommand({ Bucket, ObjectLockEnabledForBucket: true }));
      await client.send(
        new PutObjectLockConfigurationCommand({
          Bucket,
          ObjectLockConfiguration: {
            ObjectLockEnabled: 'Enabled',
            Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 27 } },
          },
        }),
      );
      const storage = await start({
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: endpoint!,
        S3_BUCKET: source,
        S3_ACCESS_KEY_ID: accessKeyId!,
        S3_SECRET_ACCESS_KEY: secretAccessKey!,
        BACKUP_S3_ENDPOINT: endpoint!,
        BACKUP_S3_BUCKET: Bucket,
        BACKUP_S3_ACCESS_KEY_ID: accessKeyId!,
        BACKUP_S3_SECRET_ACCESS_KEY: secretAccessKey!,
      });
      await roundTrip(storage, async (Key, VersionId) => {
        const result = await client.send(new GetObjectRetentionCommand({ Bucket, Key, VersionId }));
        expect(result.Retention?.Mode).toBe('COMPLIANCE');
        await client.send(new DeleteObjectCommand({ Bucket, Key }));
      });
    } finally {
      client.destroy();
    }
  },
  90000,
);

it.skipIf(!endpoint || !accessKeyId || !secretAccessKey)(
  'names missing live files and keeps locked copies on a disposable MinIO',
  async () => {
    const client = new S3Client({
      region: 'us-east-1',
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! },
    });
    const source = randomUUID();
    const Bucket = randomUUID();
    try {
      await client.send(new CreateBucketCommand({ Bucket: source }));
      await client.send(new CreateBucketCommand({ Bucket, ObjectLockEnabledForBucket: true }));
      const storage = await start({
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: endpoint!,
        S3_BUCKET: source,
        S3_ACCESS_KEY_ID: accessKeyId!,
        S3_SECRET_ACCESS_KEY: secretAccessKey!,
        BACKUP_S3_ENDPOINT: endpoint!,
        BACKUP_S3_BUCKET: Bucket,
        BACKUP_S3_ACCESS_KEY_ID: accessKeyId!,
        BACKUP_S3_SECRET_ACCESS_KEY: secretAccessKey!,
      });
      await missingFiles(storage);
    } finally {
      client.destroy();
    }
  },
  90000,
);

it.skipIf(!endpoint || !accessKeyId || !secretAccessKey)(
  'writes the deletion journal on conditions a disposable MinIO honours',
  async () => {
    const client = new S3Client({
      region: 'us-east-1',
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! },
    });
    const bucket = randomUUID();
    const live = () =>
      new S3Storage({
        endpoint,
        region: 'us-east-1',
        bucket,
        accessKeyId: accessKeyId!,
        secretAccessKey: secretAccessKey!,
        forcePathStyle: true,
        createMissingBucket: false,
      });
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      const storage = live();
      const key = 'journal/test.jsonl';
      const write = (data: string, version: string | null) =>
        storage.putIfVersion(key, Buffer.from(data), 'text/plain', version);
      expect(await storage.readVersioned(key)).toBeNull();
      await write('1', null);
      await expect(write('2', null)).rejects.toBeInstanceOf(StorageConflict);
      const first = await storage.readVersioned(key);
      await write('2', first!.version);
      await expect(write('3', first!.version)).rejects.toBeInstanceOf(StorageConflict);
      expect((await storage.readVersioned(key))!.data.toString()).toBe('2');
      await storage.delete(key);
      await expect(write('3', first!.version)).rejects.toBeInstanceOf(StorageConflict);

      // Two processes that read the same missing journal: the second create is refused and retried.
      const at = new Date();
      const request = (id: string) => ({
        id,
        kind: 'wedding' as const,
        userId: null,
        weddingId: id,
        studioId: null,
        guestId: null,
        dayContactId: null,
        requestedByUserId: null,
        requestedAt: at,
        executeAt: at,
        cancelledAt: null,
        executedAt: null,
      });
      const writers = ['a', 'b'].map((id) => ({
        id,
        journal: new DeletionJournal({} as Db, live()),
      }));
      await Promise.all(writers.map(({ id, journal }) => journal.merge([request(id)])));
      expect((await writers[0]!.journal.read()).map((entry) => entry.id)).toEqual(['a', 'b']);
    } finally {
      client.destroy();
    }
  },
  30000,
);

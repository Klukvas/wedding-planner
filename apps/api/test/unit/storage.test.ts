/** No storage call, and no scheduled scan, may wait for ever. */
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, type Server, type ServerResponse, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Db } from '@wp/db';
import { afterEach, describe, expect, it } from 'vitest';
import { backupBucket } from '../../src/modules/backup/bucket.js';
import { Local } from '../../src/modules/backup/copies.js';
import { copyPass } from '../../src/modules/backup/copy.js';
import { Codec, InvalidList } from '../../src/modules/backup/format.js';
import { checkLiveJournal, liveSnapshot } from '../../src/modules/backup/journal.js';
import { sourceSizes, storage as liveStorage } from '../../src/modules/backup/source.js';
import { createLogger } from '../../src/common/logger.js';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { DeletionJournal, JOURNAL_KEY, parseJournal } from '../../src/modules/privacy/journal.js';
import { FsStorage } from '../../src/providers/storage/fs.js';
import { S3Storage } from '../../src/providers/storage/s3.js';
import { StorageConflict, type StorageProvider } from '../../src/providers/storage/storage.js';

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

type Answer = (request: IncomingMessage, response: ServerResponse) => void;
async function serve(answer: Answer) {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => answer(request, response));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    driver: 's3' as const,
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    region: 'us-east-1',
    bucket: 'b',
    accessKeyId: 'k',
    secretAccessKey: 's',
    forcePathStyle: true,
  };
}

async function s3(answer: Answer, timeoutMs?: number, backupReads = false) {
  return new S3Storage({
    ...(await serve(answer)),
    createMissingBucket: false,
    timeoutMs,
    backupReads,
  });
}

const CALLS: [string, (storage: StorageProvider, signal?: AbortSignal) => Promise<unknown>][] = [
  ['put', (storage, signal) => storage.put('a/b', Buffer.from('x'), 'text/plain', signal)],
  ['get', (storage, signal) => storage.get('a/b', signal)],
  ['exists', (storage, signal) => storage.exists('a/b', signal)],
  ['delete', (storage, signal) => storage.delete('a/b', signal)],
  ['deletePrefix', (storage, signal) => storage.deletePrefix('a', signal)],
  ['list', (storage, signal) => storage.list('a', signal)],
];

const silent = () => {};

describe('a storage that never answers', () => {
  it.each(CALLS)(
    '%s gives up at its time limit',
    async (_name, call) => {
      const storage = await s3(silent, 300);
      await expect(call(storage)).rejects.toThrow(/abort|timeout/i);
    },
    5_000,
  );

  it.each(CALLS)(
    '%s gives up when its caller does',
    async (_name, call) => {
      const storage = await s3(silent);
      await expect(call(storage, AbortSignal.timeout(200))).rejects.toThrow(/abort|timeout/i);
    },
    5_000,
  );

  it('does not wait for the rest of a download that stopped', async () => {
    const storage = await s3((_request, response) => {
      response.writeHead(200, { 'content-length': '10' });
      response.write('abc');
    }, 300);
    await expect(storage.get('a/b')).rejects.toThrow(/abort|timeout/i);
  }, 5_000);
});

const LIST = `<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
<IsTruncated>false</IsTruncated><Contents><Key>a/1</Key></Contents><Contents><Key>a/2</Key></Contents>
</ListBucketResult>`;
const deleted = (errors: string) =>
  `<?xml version="1.0"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${errors}</DeleteResult>`;

it.each(['', 'same'])('rejects truncated listings without a new token (%s)', async (token) => {
  let calls = 0;
  const storage = await s3(
    (_request, response) => {
      const next = token ? `<NextContinuationToken>${token}</NextContinuationToken>` : '';
      response.end(
        ++calls <= 2
          ? LIST.replace('false', 'true')
              .replace('<Contents>', next + '<Contents>')
              .replaceAll('</Key>', '</Key><Size>1</Size>')
          : LIST,
      );
    },
    1000,
    true,
  );
  await expect(storage.list()).rejects.toThrow();
  expect(calls).toBe(token ? 2 : 1);
});

it('keeps ordinary application reads independent of backup listing and status checks', async () => {
  const source = await s3((req, res) => {
    if (req.url!.includes('list-type')) {
      res.end(LIST.replace('false', 'true'));
    } else {
      res.writeHead(403);
      res.end('<Error><Code>NoSuchKey</Code></Error>');
    }
  });
  expect(await source.list()).toEqual(['a/1', 'a/2']);
  await expect(source.get('a/1')).rejects.toMatchObject({ code: 'not_found' });
});

describe('removing a folder', () => {
  const answering = (errors: string) =>
    s3((request, response) => {
      response.writeHead(200, { 'content-type': 'application/xml' });
      response.end(request.method === 'GET' ? LIST : deleted(errors));
    });

  it('fails when the reply refuses some of the objects', async () => {
    const storage = await answering('<Error><Key>a/2</Key><Code>InternalError</Code></Error>');
    await expect(storage.deletePrefix('a')).rejects.toThrow('1 object');
  });

  it('succeeds when the reply refuses none', async () => {
    const storage = await answering('');
    await expect(storage.deletePrefix('a')).resolves.toBeUndefined();
  });
});

describe('the file storage', () => {
  async function files() {
    const root = await mkdtemp(join(tmpdir(), 'wp-fs-'));
    dirs.push(root);
    return new FsStorage(root);
  }

  async function locked(age = 0) {
    const root = await mkdtemp(join(tmpdir(), 'wp-fs-'));
    dirs.push(root);
    const lock = join(root, 'j', 'a.lock');
    await mkdir(join(root, 'j'));
    await writeFile(lock, 'another writer');
    const then = (Date.now() - age) / 1000;
    await utimes(lock, then, then);
    return { storage: new FsStorage(root), lock };
  }

  it('replaces only the version that was read', async () => {
    const storage = await files();
    expect(await storage.readVersioned('j/a')).toBeNull();
    await storage.putIfVersion('j/a', Buffer.from('1'), 't', null);
    await expect(storage.putIfVersion('j/a', Buffer.from('2'), 't', null)).rejects.toBeInstanceOf(
      StorageConflict,
    );
    const first = await storage.readVersioned('j/a');
    await storage.putIfVersion('j/a', Buffer.from('2'), 't', first!.version);
    await expect(
      storage.putIfVersion('j/a', Buffer.from('3'), 't', first!.version),
    ).rejects.toBeInstanceOf(StorageConflict);
    expect(await storage.get('j/a')).toEqual(Buffer.from('2'));
    expect(await storage.list()).toEqual(['j/a']);
  });

  it('takes an empty file for a failed read', async () => {
    const storage = await files();
    await storage.put('j/a', Buffer.alloc(0), 't');
    await expect(storage.readVersioned('j/a')).rejects.toThrow('empty');
  });

  it('waits while another writer holds the lock', async () => {
    const { storage, lock } = await locked();
    let written = false;
    const write = storage.putIfVersion('j/a', Buffer.from('1'), 't', null).then(() => {
      written = true;
    });
    await sleep(300);
    expect(written).toBe(false);
    await rm(lock);
    await write;
    expect(await storage.list()).toEqual(['j/a']);
  });

  it('breaks a lock left by a writer that was killed', async () => {
    const { storage } = await locked(10 * 60_000);
    await storage.putIfVersion('j/a', Buffer.from('1'), 't', null);
    expect(await storage.get('j/a')).toEqual(Buffer.from('1'));
    expect(await storage.list()).toEqual(['j/a']);
  });

  it('writes nothing for a caller that gave up', async () => {
    const storage = await files();
    await expect(
      storage.put('a/b', Buffer.from('x'), 'text/plain', AbortSignal.abort()),
    ).rejects.toThrow(/abort/i);
    expect(await storage.list()).toEqual([]);
  });

  it('lists every key, or those of one folder', async () => {
    const storage = await files();
    for (const key of ['a/b/c', 'a/d', 'e/f']) await storage.put(key, Buffer.from('x'), 't');
    expect((await storage.list()).sort()).toEqual(['a/b/c', 'a/d', 'e/f']);
    expect((await storage.list('a')).sort()).toEqual(['a/b/c', 'a/d']);
    expect(await storage.list('nothing')).toEqual([]);
  });
});

describe('scheduled scans', () => {
  const registry = () => new CronRegistry(createLogger('silent'), { capture: () => {} } as never);

  it('go on past one that never ends, and do not start it twice', async () => {
    const cron = registry();
    let started = 0;
    let after = 0;
    cron.register('hung', () => {
      started += 1;
      return new Promise<void>(() => {});
    });
    cron.register('next', async () => {
      after += 1;
    });
    const first = await cron.runAll(new Date(), undefined, 50);
    const second = await cron.runAll(new Date(), undefined, 50);
    expect(first).toEqual({ ran: ['next'], failed: ['hung'] });
    expect(second).toEqual({ ran: ['next'], failed: [] });
    expect([started, after]).toEqual([1, 2]);
  }, 5_000);

  it('stop being waited for when the run is out of time', async () => {
    const cron = registry();
    cron.register('hung', () => new Promise<void>(() => {}));
    await expect(cron.runAll(new Date(), AbortSignal.timeout(50))).resolves.toEqual({
      ran: [],
      failed: ['hung'],
    });
  }, 5_000);
});

describe('backup reads of live S3 storage', () => {
  const journal = 'journal/deletions.jsonl';
  it.each([403, 500])('never accepts NoSuchKey with status %i as absence', async (status) => {
    const storage = await s3(
      (_req, res) => {
        res.writeHead(status);
        res.end('<Error><Code>NoSuchKey</Code></Error>');
      },
      3000,
      true,
    );
    await expect(storage.get(journal)).rejects.toMatchObject({
      $metadata: { httpStatusCode: status },
    });
  });

  it('accepts only a missing key, including a current delete marker, not a missing bucket', async () => {
    let code = 'NoSuchBucket';
    const storage = await s3(
      (_req, res) => {
        res.writeHead(404, { 'x-amz-delete-marker': 'true' });
        res.end('<Error><Code>' + code + '</Code></Error>');
      },
      1000,
      true,
    );
    await expect(storage.get(journal)).rejects.toMatchObject({ name: 'NoSuchBucket' });
    code = 'NoSuchKey';
    await expect(storage.get(journal)).rejects.toMatchObject({ code: 'not_found' });
  });

  it.each(['partial', 'cut chunked', 'cut', 'timeout'])(
    'rejects a %s journal body',
    async (mode) => {
      const storage = await s3(
        (_req, res) => {
          if (mode === 'partial') res.writeHead(206, { 'content-length': '0' });
          else if (mode === 'cut chunked') {
            res.writeHead(200, { 'transfer-encoding': 'chunked' });
            res.write('abc');
            res.socket?.end(); // No terminating zero chunk.
            return;
          } else res.writeHead(200, { 'content-length': '10' });
          if (mode === 'timeout') res.write('abc');
          else if (mode === 'cut') {
            res.write('abc');
            res.socket?.end();
          } else res.end();
        },
        500,
        true,
      );
      await expect(storage.get(journal)).rejects.toThrow();
    },
  );

  it.each(['', '<ListBucketResult/>', LIST, LIST.replace('false', 'true')])(
    'refuses an incomplete live inventory %#',
    async (xml) => {
      const storage = await s3((_req, res) => res.end(xml), 1000, true);
      await expect(storage.list()).rejects.toThrow();
    },
  );
});

it('compares the pre-export outcome even when the export contains the same request id', async () => {
  const at = '2030-01-01T00:00:00Z';
  const request = { id: 'a', kind: 'wedding', weddingId: 'w', requestedAt: at, executeAt: at };
  const pending = Buffer.from(JSON.stringify(request) + '\n');
  const done = Buffer.from(JSON.stringify({ ...request, executedAt: at }) + '\n');
  let stored = pending;
  const config = await serve((_req, res) => res.end(stored));
  const source = liveStorage(config);
  const union = await checkLiveJournal(config, source, pending, done);
  expect(union?.get('a')).toBe(done.toString().trim());
  stored = done;
  expect(await checkLiveJournal(config, source, done, pending)).toBeUndefined();
  stored = Buffer.from('\n' + done.toString() + done.toString());
  expect(await liveSnapshot(config, source, false)).toEqual(stored);
});

it.each(['fs', 's3'])('accepts a %s journal that does not exist yet', async (driver) => {
  const none = Buffer.alloc(0);
  const config =
    driver === 's3'
      ? await serve((_req, res) => {
          res.writeHead(404);
          res.end('<Error><Code>NoSuchKey</Code></Error>');
        })
      : { driver: 'fs' as const, dir: join(tmpdir(), 'wp-no-storage-' + randomUUID()) };
  const source = liveStorage(config);
  expect(await liveSnapshot(config, source, true)).toEqual(none);
  expect(await liveSnapshot(config, source, false)).toEqual(none);
  expect(await checkLiveJournal(config, source, none, none)).toBeUndefined();
});

it.each([200, 404])(
  'rejects an empty post-export read (%i) after a nonempty export',
  async (status) => {
    const config = await serve((_req, res) => {
      res.writeHead(status);
      res.end(status === 404 ? '<Error><Code>NoSuchKey</Code></Error>' : '');
    });
    const at = '2030-01-01T00:00:00Z';
    const data = Buffer.from(
      JSON.stringify({ id: 'a', kind: 'wedding', weddingId: 'w', requestedAt: at, executeAt: at }),
    );
    await expect(checkLiveJournal(config, liveStorage(config), data)).rejects.toThrow(InvalidList);
  },
);

it('accepts a header-only current delete marker only on a backup 404', async () => {
  let deleted = true;
  const answer: Answer = (_req, res) => {
    res.writeHead(404, deleted ? { 'x-amz-delete-marker': 'true' } : {});
    res.end();
  };
  const source = await s3(answer, 1000, true);
  await expect(source.get('journal/deletions.jsonl')).rejects.toMatchObject({ code: 'not_found' });
  await expect((await s3(answer)).get('journal/deletions.jsonl')).rejects.toMatchObject({
    name: 'NotFound',
  });
  deleted = false;
  await expect(source.get('journal/deletions.jsonl')).rejects.toMatchObject({ name: 'NotFound' });
});

it('reads chunked uploads and lists sizes without optional echoes or KeyCount', async () => {
  const key = 'studios/s/logo/a.png';
  let data = 'abc';
  const config = await serve((req, res) => {
    if (req.url!.includes('list-type')) {
      res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>
        <Contents><Key>${key}</Key><Size>3</Size></Contents></ListBucketResult>`);
    } else {
      res.writeHead(200, { 'transfer-encoding': 'chunked' });
      res.end(data);
    }
  });
  const source = liveStorage(config);
  expect(await source.list()).toEqual([key]);
  const signal = AbortSignal.timeout(3000);
  const { sizes } = await sourceSizes(config, source, new Set([key]), signal);
  expect(sizes.get(key)).toBe(3);
  expect(await source.get(key)).toEqual(Buffer.from(data));
  data = '';
  expect(await source.get(key)).toEqual(Buffer.alloc(0));
  const dir = await mkdtemp(join(tmpdir(), 'wp-upload-'));
  dirs.push(dir);
  const copies = new Local(dir, async () => ({ bsize: 1, bavail: 4e9, blocks: 5e9 }));
  await expect(
    copyPass({
      sizes,
      source,
      signal,
      copies,
      codec: new Codec(Buffer.alloc(0)),
      previous: [],
      entries: [],
    }),
  ).rejects.toThrow('S3 live upload');
  expect((await copies.inventory()).size).toBe(0);
});

it.each(['<Name>other</Name>', '<Prefix>partial/</Prefix>', '<KeyCount>2</KeyCount>'])(
  'rejects a contradictory live listing field %s',
  async (field) => {
    const source = await s3(
      (_req, res) =>
        res.end(
          '<ListBucketResult><IsTruncated>false</IsTruncated>' + field + '</ListBucketResult>',
        ),
      1000,
      true,
    );
    await expect(source.list()).rejects.toThrow();
  },
);

async function bucketServer(answer: Answer) {
  const config = await serve(answer);
  return backupBucket({
    BACKUP_S3_BUCKET: config.bucket,
    BACKUP_S3_ENDPOINT: config.endpoint,
    BACKUP_S3_ACCESS_KEY_ID: config.accessKeyId,
    BACKUP_S3_SECRET_ACCESS_KEY: config.secretAccessKey,
  });
}

it('continues a version listing with only an advancing key and no bucket or prefix echo', async () => {
  const markers: (string | null)[] = [];
  const bucket = await bucketServer((req, res) => {
    const params = new URL(req.url!, 'http://localhost').searchParams;
    markers.push(params.get('key-marker'), params.get('version-id-marker'));
    const first = markers.length === 2;
    res.end(`<ListVersionsResult><IsTruncated>${first}</IsTruncated>
      ${first ? '<NextKeyMarker>files/a</NextKeyMarker>' : ''}
      <Version><Key>files/${first ? 'a' : 'b'}</Key><Size>31</Size><VersionId>v</VersionId></Version>
      </ListVersionsResult>`);
  });
  expect(await bucket.inventory()).toEqual(
    new Map([
      ['files/a:v', 31],
      ['files/b:v', 31],
    ]),
  );
  expect(markers).toEqual([null, null, 'files/a', null]);
});

it.each(['', '<Name>other</Name>', '<Prefix>other/</Prefix>', 'repeat', 'backwards'])(
  'refuses an incomplete or inconsistent version listing (%s)',
  async (mode) => {
    let calls = 0;
    const bucket = await bucketServer((_req, res) => {
      calls++;
      if (!mode) return res.end();
      const next = !mode.startsWith('<') && calls <= 2;
      const key = mode === 'backwards' && calls === 2 ? 'a' : 'b';
      res.end(`<ListVersionsResult><IsTruncated>${next}</IsTruncated>
        ${next ? '<NextKeyMarker>files/' + key + '</NextKeyMarker>' : mode}
        </ListVersionsResult>`);
    });
    await expect(bucket.inventory()).rejects.toThrow('backup bucket versions');
  },
);

it('checks chunked pinned bytes against the manifest and authenticates the copy', async () => {
  const codec = new Codec(Buffer.alloc(32, 1));
  const data = Buffer.from('abc');
  const { entry: packed, body } = codec.pack('studios/s/logo/a.png', data, new Date());
  const entry = { ...packed, versionId: 'v' };
  let mode = 'ok';
  const bucket = await bucketServer((_req, res) => {
    res.writeHead(200, { 'x-amz-version-id': 'v', 'transfer-encoding': 'chunked' });
    res.write(mode === 'short' ? body.subarray(1) : body);
    if (mode === 'cut') res.socket?.end();
    else res.end();
  });
  expect(codec.unpack(entry, await bucket.get(entry))).toEqual(data);
  mode = 'short';
  await expect(bucket.get(entry)).rejects.toThrow();
  mode = 'cut';
  await expect(bucket.get(entry)).rejects.toThrow();
  mode = 'ok';
  body[0] = body[0]! ^ 1;
  const damaged = await bucket.get(entry);
  expect(() => codec.unpack(entry, damaged)).toThrow();
});

interface Bucket {
  objects: Map<string, { body: Buffer; etag: string }>;
  puts: string[];
}

/** One bucket that keeps ETags and honours write conditions, unless told otherwise. */
async function versioned(
  faults: { get?: Answer[]; ignoreConditions?: boolean; putStatus?: number } = {},
) {
  const bucket: Bucket = { objects: new Map(), puts: [] };
  let serial = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const path = new URL(request.url!, 'http://s3').pathname;
      const key = decodeURIComponent(path.replace(/^\/b\//, ''));
      const stored = bucket.objects.get(key);
      const fail = (status: number, code: string) => {
        response.writeHead(status, { 'content-type': 'application/xml' });
        response.end(`<Error><Code>${code}</Code></Error>`);
      };
      if (request.method === 'GET') {
        const fault = faults.get?.shift();
        if (fault) return fault(request, response);
        if (!stored) return fail(404, 'NoSuchKey');
        response.writeHead(200, { etag: stored.etag, 'content-length': stored.body.length });
        return response.end(stored.body);
      }
      bucket.puts.push(key);
      if (faults.putStatus) return fail(faults.putStatus, 'NotImplemented');
      const match = request.headers['if-match'];
      if (!faults.ignoreConditions) {
        if (request.headers['if-none-match'] === '*' && stored)
          return fail(412, 'PreconditionFailed');
        if (match && !stored) return fail(404, 'NoSuchKey');
        if (match && match !== stored!.etag) return fail(412, 'PreconditionFailed');
      }
      const etag = `"${++serial}"`;
      bucket.objects.set(key, { body: Buffer.concat(chunks), etag });
      response.writeHead(200, { etag });
      response.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const storage = new S3Storage({
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    region: 'us-east-1',
    bucket: 'b',
    accessKeyId: 'k',
    secretAccessKey: 's',
    forcePathStyle: true,
    createMissingBucket: false,
    timeoutMs: 3000,
  });
  return { bucket, journal: new DeletionJournal({} as Db, storage) };
}

describe('the deletion journal on S3', () => {
  const at = '2030-01-01T00:00:00.000Z';
  const line = (id: string) =>
    JSON.stringify({ id, kind: 'wedding', weddingId: id, requestedAt: at, executeAt: at }) + '\n';
  const entry = (id: string) => parseJournal(line(id));
  const stored = (bucket: Bucket) =>
    parseJournal(bucket.objects.get(JOURNAL_KEY)?.body.toString() ?? '').map((e) => e.id);
  const keep = (bucket: Bucket, id: string) =>
    bucket.objects.set(JOURNAL_KEY, { body: Buffer.from(line(id)), etag: '"0"' });
  const answer =
    (status: number, body: string): Answer =>
    (_request, response) => {
      response.writeHead(status);
      response.end(body);
    };
  const journalWrites = (bucket: Bucket) => bucket.puts.filter((key) => key === JOURNAL_KEY);

  it('keeps a stored entry when one read wrongly answers that the journal is missing', async () => {
    const { bucket, journal } = await versioned({
      get: [answer(404, '<Error><Code>NoSuchKey</Code></Error>')],
    });
    keep(bucket, 'a');
    await journal.merge(entry('b'));
    expect(stored(bucket)).toEqual(['a', 'b']);
  });

  it.each([
    ['NoSuchKey with status 403', answer(403, '<Error><Code>NoSuchKey</Code></Error>')],
    ['an empty answer', answer(200, '')],
  ])('writes nothing after %s', async (_case, fault) => {
    const { bucket, journal } = await versioned({ get: [fault] });
    keep(bucket, 'a');
    await expect(journal.merge(entry('b'))).rejects.toThrow();
    expect(journalWrites(bucket)).toEqual([]);
    expect(stored(bucket)).toEqual(['a']);
  });

  it('writes nothing after an answer without a version', async () => {
    const { bucket, journal } = await versioned({
      get: [
        (_request, response) => {
          response.writeHead(200, { 'content-length': Buffer.byteLength(line('a')) });
          response.end(line('a'));
        },
      ],
    });
    keep(bucket, 'a');
    await expect(journal.merge(entry('b'))).rejects.toThrow();
    expect(journalWrites(bucket)).toEqual([]);
  });

  it('checks once that a second create is refused, then writes on conditions', async () => {
    const { bucket, journal } = await versioned();
    await journal.merge(entry('a'));
    await journal.merge(entry('b'));
    expect(bucket.puts).toEqual([
      'journal/conditional-check',
      'journal/conditional-check',
      JOURNAL_KEY,
      JOURNAL_KEY,
    ]);
    expect(stored(bucket)).toEqual(['a', 'b']);
  });

  it('takes a refusal over an earlier check object as proof', async () => {
    const { bucket, journal } = await versioned();
    bucket.objects.set('journal/conditional-check', { body: Buffer.from('1'), etag: '"0"' });
    await journal.merge(entry('a'));
    expect(bucket.puts).toEqual(['journal/conditional-check', JOURNAL_KEY]);
  });

  it.each([
    ['ignores conditions', { ignoreConditions: true }],
    ['does not support them', { putStatus: 501 }],
  ])('refuses to write the journal on storage that %s', async (_case, faults) => {
    const { bucket, journal } = await versioned(faults);
    keep(bucket, 'a');
    await expect(journal.merge(entry('b'))).rejects.toMatchObject({
      name: 'ConditionalWritesIgnored',
    });
    expect(journalWrites(bucket)).toEqual([]);
    expect(stored(bucket)).toEqual(['a']);
  });
});

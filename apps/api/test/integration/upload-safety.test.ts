/**
 * No stored object may be left without a row that names it, wherever the process dies and
 * whatever the storage does, and nobody waits for an upload (infra/stored-files.ts).
 */
import { writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { addDays, addMonths, toDbDate, todayIn } from '@wp/core/time';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bodies } from '../../src/common/body-admission.js';
import { uploads } from '../../src/common/bounded-upload.js';
import { ContractsService } from '../../src/modules/budget/contracts.service.js';
import { ExportWorker } from '../../src/modules/print/export.worker.js';
import { DeletionService } from '../../src/modules/privacy/deletion.service.js';
import { Retention } from '../../src/modules/privacy/retention.js';
import { SiteMedia } from '../../src/modules/site/media.service.js';
import { BrandService } from '../../src/modules/studios/brand.service.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import { addHousehold, couple, ok, upload, type Fixture } from './fixtures.js';
import { buyFull } from './floor-fixtures.js';
import { Client, startTestApp, type TestApp } from './harness.js';
import { objectKeys, orphans } from './storage-fixtures.js';
import { studio } from './studio-fixtures.js';

let t: TestApp;
let storage: StorageProvider;
let worker: ExportWorker;
beforeAll(async () => {
  t = await startTestApp();
  storage = t.app.get<StorageProvider>(STORAGE);
  worker = t.app.get(ExportWorker);
});
afterAll(() => t.close());
afterEach(() => {
  vi.restoreAllMocks();
});

const NOTE = 'арахіс';
const DAY = 86_400_000;
/** Long enough after an upload began for the scan to treat it as over. */
const settled = () => new Date(Date.now() + 20 * 60_000);
const scan = (at = settled()) => worker.cleanup(at);
const never = () => new Promise<never>(() => {});
let serial = 0;

interface Wedding {
  f: Fixture;
  guestId: string;
}

async function wedding(): Promise<Wedding> {
  serial += 1;
  const f = await couple(t, `upload${serial}@example.test`);
  const household = await addHousehold(f, {
    name: 'Шевчуки',
    guests: [{ firstName: 'Марія' }, { firstName: 'Петро' }],
    events: [f.events.banquet],
  });
  const guestId = household.guests[0]!.id;
  await ok(
    f.client.request('PUT', `${f.base}/guests/${guestId}/dietary`, {
      text: NOTE,
      consentAttested: true,
    }),
    204,
  );
  return { f, guestId };
}

/** An export the queue knows nothing about, so that only the test runs it. */
async function job(w: Wedding, dietary = true): Promise<string> {
  const row = await t.db.exportJob.create({
    data: {
      weddingId: w.f.weddingId,
      kind: 'kitchen_csv',
      containsSensitive: dietary,
      requestedByUserId: w.f.userId,
      params: { locale: 'uk', paper: 'a4', names: true, dietary, allergyNames: dietary },
    },
  });
  return row.id;
}

const run = (id: string, attempt = 1) =>
  worker.run(id, { jobId: id, attempt, signal: new AbortController().signal });

const exportObjects = async (w: Wedding) =>
  (await objectKeys(t)).filter((key) => key.startsWith(`weddings/${w.f.weddingId}/exports/`));

async function holdingNote(w: Wedding): Promise<string[]> {
  const found = [];
  for (const key of await exportObjects(w)) {
    if ((await storage.get(key)).toString('utf8').includes(NOTE)) found.push(key);
  }
  return found;
}

type Point = 'before the upload' | 'after the upload' | 'before activation' | 'after activation';

/** Runs the export until that point and leaves it there for ever, as a killed process would. */
async function dieAt(point: Point, id: string): Promise<void> {
  let died!: () => void;
  const dead = new Promise<void>((resolve) => (died = resolve));
  const die = () => {
    died();
    return never();
  };
  const put = storage.put.bind(storage);
  const transaction = t.db.$transaction.bind(t.db) as (...args: unknown[]) => Promise<unknown>;
  const putSpy = vi.spyOn(storage, 'put');
  if (point === 'before the upload') putSpy.mockImplementation(die);
  if (point === 'after the upload') {
    putSpy.mockImplementation(async (...args) => {
      await put(...args);
      return die();
    });
  }
  let calls = 0;
  const spy = vi.spyOn(t.db, '$transaction').mockImplementation((async (
    work: (tx: unknown) => Promise<unknown>,
    options: unknown,
  ) => {
    calls += 1;
    // The first one commits the row, the second makes it live.
    if (calls !== 2 || !point.endsWith('activation')) return transaction(work, options);
    if (point === 'after activation') {
      await transaction(work, options);
      return die();
    }
    const lost = new Error('the commit never happened');
    await transaction(async (tx: unknown) => {
      await work(tx);
      throw lost;
    }, options).catch((error: unknown) => {
      if (error !== lost) throw error;
    });
    return die();
  }) as never);
  void run(id);
  await dead;
  putSpy.mockRestore();
  spy.mockRestore();
}

/** Each must be answered while the storage and the dead export are whatever they are. */
async function quickly(work: Promise<unknown>): Promise<void> {
  const started = Date.now();
  await work;
  expect(Date.now() - started).toBeLessThan(5_000);
}

const withdraw = (w: Wedding) =>
  ok(w.f.client.request('DELETE', `${w.f.base}/guests/${w.guestId}/dietary`), 204);

const erase = (w: Wedding) =>
  ok(w.f.client.post(`${w.f.base}/privacy/guests/${w.guestId}/erase`, { confirm: true }), 204);

async function retention(w: Wedding): Promise<void> {
  const date = addMonths(addDays(todayIn('UTC', new Date()), 14), -6);
  await t.db.wedding.update({ where: { id: w.f.weddingId }, data: { date: toDbDate(date) } });
  const retentionJob = t.app.get(Retention);
  await retentionJob.run(new Date());
  await retentionJob.run(new Date(Date.now() + 15 * DAY));
}

/** The storage refuses while the wedding goes: only its rows can finish the job later. */
async function deleteWedding(w: Wedding): Promise<void> {
  await ok(
    w.f.client.post(`${w.f.base}/privacy/deletion`, { password: 'correct-horse-battery' }),
    201,
  );
  const one = vi.spyOn(storage, 'delete').mockRejectedValue(new Error('down'));
  const all = vi.spyOn(storage, 'deletePrefix').mockRejectedValue(new Error('down'));
  // The last sweep of the run meets the same refusal.
  await t.app
    .get(DeletionService)
    .executeDue(new Date(Date.now() + 31 * DAY))
    .catch((error: Error) => expect(error.message).toBe('down'));
  one.mockRestore();
  all.mockRestore();
  expect(await t.db.wedding.count({ where: { id: w.f.weddingId } })).toBe(0);
}

const FOLLOWED_BY: [string, (w: Wedding, id: string) => Promise<unknown>, takes: boolean][] = [
  ['a withdrawal', (w) => quickly(withdraw(w)), true],
  [
    'the removal of the guest',
    (w) =>
      quickly(
        ok(w.f.client.request('DELETE', `${w.f.base}/guests/${w.guestId}?confirm=true`), 204),
      ),
    true,
  ],
  ['an erasure', (w) => quickly(erase(w)), true],
  ['retention', retention, true],
  ['the deletion of the wedding', deleteWedding, true],
  [
    'the deletion of the export',
    (w, id) => ok(w.f.client.request('DELETE', `${w.f.base}/exports/${id}`), 204),
    false,
  ],
  ['nothing: the job is never retried', async () => {}, false],
  ['a retry of the job', (_w, id) => run(id, 2), false],
];

describe.each<Point>([
  'before the upload',
  'after the upload',
  'before activation',
  'after activation',
])('a process killed %s', (point) => {
  it.each(FOLLOWED_BY)(
    'leaves nothing unnamed after %s',
    async (_name, follow, takes) => {
      const w = await wedding();
      const id = await job(w);
      await dieAt(point, id);
      await follow(w, id);
      await scan();
      expect(await orphans(t)).toEqual([]);
      if (takes) expect(await holdingNote(w)).toEqual([]);
      expect((await exportObjects(w)).length).toBeLessThanOrEqual(1);
    },
    60_000,
  );
});

describe('a storage that is slow, failing or silent', () => {
  /** Holds the upload of the export until released. */
  function holdUpload() {
    const put = storage.put.bind(storage);
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (reached = resolve));
    const spy = vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
      reached();
      await gate;
      await put(...args);
    });
    return { started, release, spy };
  }

  const state = (id: string) => t.db.exportJob.findUniqueOrThrow({ where: { id } });

  it('lets the scan run during an upload without touching it', async () => {
    const w = await wedding();
    const id = await job(w);
    const held = holdUpload();
    const running = run(id);
    await held.started;
    await scan(new Date());
    held.release();
    await running;
    expect(await state(id)).toMatchObject({ status: 'done', errorCode: null });
    expect(await exportObjects(w)).toHaveLength(1);
    expect(await orphans(t)).toEqual([]);
  });

  it('lets an upload finish when somebody without a note is removed', async () => {
    const w = await wedding();
    const other = await t.db.guest.findFirstOrThrow({
      where: { weddingId: w.f.weddingId, id: { not: w.guestId } },
    });
    const id = await job(w);
    const held = holdUpload();
    const running = run(id);
    await held.started;
    await ok(w.f.client.request('DELETE', `${w.f.base}/guests/${other.id}?confirm=true`), 204);
    held.release();
    await running;
    expect(await state(id)).toMatchObject({ status: 'done', errorCode: null });
    expect(await holdingNote(w)).toHaveLength(1);
  });

  it('answers a withdrawal while an upload outlasts every transaction', async () => {
    const w = await wedding();
    const id = await job(w);
    const held = holdUpload();
    const running = run(id);
    await held.started;
    // Longer than the five seconds a transaction may take.
    await sleep(6_000);
    await quickly(withdraw(w));
    held.release();
    await running;
    expect(await state(id)).toMatchObject({ status: 'failed', errorCode: 'data_removed' });
    expect(await exportObjects(w)).toEqual([]);
    expect(await t.db.storedFile.count({ where: { weddingId: w.f.weddingId } })).toBe(0);
  }, 30_000);

  it('removes an object that lands after the scan marked its row, from a dead process', async () => {
    const w = await wedding();
    const id = await job(w);
    const put = storage.put.bind(storage);
    let land!: () => Promise<void>;
    let reached!: () => void;
    const started = new Promise<void>((resolve) => (reached = resolve));
    vi.spyOn(storage, 'put').mockImplementation((...args) => {
      land = () => put(...args);
      reached();
      return never();
    });
    void run(id);
    await started;
    await quickly(withdraw(w));
    await scan(new Date());
    await land();
    expect(await holdingNote(w)).toHaveLength(1);
    await scan();
    expect(await exportObjects(w)).toEqual([]);
  });

  it('keeps nothing when the upload fails', async () => {
    const w = await wedding();
    const id = await job(w);
    vi.spyOn(storage, 'put').mockRejectedValue(new Error('refused'));
    await expect(run(id)).rejects.toThrow('refused');
    await expect(run(id, 2)).rejects.toThrow('refused');
    expect(await state(id)).toMatchObject({ status: 'failed' });
    await scan();
    expect(await exportObjects(w)).toEqual([]);
    expect(await orphans(t)).toEqual([]);
  });

  it('finds the object of a lost reply once the storage answers again', async () => {
    const w = await wedding();
    const id = await job(w);
    const put = storage.put.bind(storage);
    vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
      await put(...args);
      throw new Error('reply lost');
    });
    vi.spyOn(storage, 'delete').mockRejectedValue(new Error('down'));
    await expect(run(id)).rejects.toThrow('reply lost');
    await quickly(withdraw(w));
    await scan();
    expect(await holdingNote(w)).toHaveLength(1);
    vi.restoreAllMocks();
    await scan();
    expect(await exportObjects(w)).toEqual([]);
    expect(await orphans(t)).toEqual([]);
  });

  it('does not keep a withdrawal waiting for a slow removal', async () => {
    const w = await wedding();
    const id = await job(w);
    await run(id);
    vi.spyOn(storage, 'delete').mockImplementation(never);
    await quickly(withdraw(w));
    expect(await state(id)).toMatchObject({ errorCode: 'data_removed' });
    vi.restoreAllMocks();
    await scan();
    expect(await exportObjects(w)).toEqual([]);
  });

  it.each([
    ['retention', retention],
    ['an erasure', erase],
  ])('keeps the row of a plain export until %s could remove it', async (_name, remove) => {
    const w = await wedding();
    const id = await job(w, false);
    await run(id);
    vi.spyOn(storage, 'delete').mockRejectedValue(new Error('down'));
    await remove(w);
    vi.restoreAllMocks();
    expect(await exportObjects(w)).toHaveLength(1);
    await scan(new Date());
    expect(await exportObjects(w)).toEqual([]);
  });

  it('removes what a process killed in the middle of a write left behind', async () => {
    const key = 'weddings/w/exports/e.csv';
    const { storage: config } = t.config;
    if (config.driver !== 'fs') throw new Error('The tests run on the file storage');
    await storage.put(key, Buffer.from('a'), 'text/csv');
    await writeFile(join(config.dir, `${key}.1234.tmp`), NOTE);
    await storage.delete(key);
    expect((await objectKeys(t)).filter((found) => found.startsWith(key))).toEqual([]);
  });
});

describe('every other upload', () => {
  const picture = () =>
    sharp({ create: { width: 600, height: 400, channels: 3, background: '#556677' } })
      .jpeg()
      .toBuffer();

  /** Starts the upload, lets the first object be written and kills the process there. */
  async function dieAfterUpload(start: () => Promise<unknown>): Promise<void> {
    const put = storage.put.bind(storage);
    let died!: () => void;
    const dead = new Promise<void>((resolve) => (died = resolve));
    const spy = vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
      await put(...args);
      died();
      return never();
    });
    void start();
    await dead;
    spy.mockRestore();
  }

  const under = async (prefix: string) =>
    (await objectKeys(t)).filter((key) => key.startsWith(prefix));

  async function paidWedding() {
    const w = await wedding();
    await buyFull(t, w.f.weddingId, w.f.userId);
    return w;
  }

  async function contract(w: Wedding) {
    const vendor = await t.db.vendor.create({
      data: { weddingId: w.f.weddingId, name: 'Florist' },
    });
    const caller = {
      context: { wedding: { id: w.f.weddingId } },
      session: { user: { id: w.f.userId, name: 'Test' } },
    } as Parameters<ContractsService['replace']>[0];
    return () =>
      t.app.get(ContractsService).replace(caller, vendor.id, {
        data: Buffer.from('%PDF-1.7\n%%EOF\n'),
        name: 'contract.pdf',
      });
  }

  const UPLOADS: [string, (w: Wedding) => Promise<() => Promise<unknown>>][] = [
    ['a contract', contract],
    [
      'a photo',
      async (w) => {
        const data = await picture();
        return () => t.app.get(SiteMedia).store(w.f.weddingId, 'site_photo', data);
      },
    ],
    [
      'an AI picture',
      async (w) => {
        const data = await picture();
        return () => t.app.get(SiteMedia).store(w.f.weddingId, 'ai_image', data);
      },
    ],
  ];

  it.each(UPLOADS)(
    '%s goes with the scan when the process dies',
    async (_name, prepare) => {
      const w = await paidWedding();
      await dieAfterUpload(await prepare(w));
      const prefix = `weddings/${w.f.weddingId}/`;
      expect(await under(prefix)).not.toEqual([]);
      await scan();
      expect(await under(prefix)).toEqual([]);
      expect(await orphans(t)).toEqual([]);
    },
    60_000,
  );

  it.each(UPLOADS)(
    '%s goes with its wedding even if the storage refuses at first',
    async (_name, prepare) => {
      const w = await paidWedding();
      const start = await prepare(w);
      await start();
      await dieAfterUpload(start);
      await deleteWedding(w);
      await scan();
      expect(await under(`weddings/${w.f.weddingId}/`)).toEqual([]);
    },
    60_000,
  );

  it('holds two photos of one user in flight and refuses a third before reading it', async () => {
    const w = await paidWedding();
    const path = `${w.f.base}/site/media`;
    const data = await picture();
    const put = storage.put.bind(storage);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(storage, 'put').mockImplementation(async (...args) => {
      await held;
      await put(...args);
    });
    const send = (client = w.f.client) =>
      upload<{ error?: { code: string } }>(t, client, path, data, { target: 'gallery' });
    const first = [send(), send()];
    try {
      await vi.waitFor(() => expect(uploads.heldBy(w.f.userId)).toBe(2));
      const refused = await send();
      expect(refused.status).toBe(429);
      expect(refused.headers.get('retry-after')).toBe('10');
      expect(refused.body.error?.code).toBe('rate_limited');
      // A stranger is stopped by the access guard and never counted.
      expect((await send(new Client(t.url, t.config))).status).toBe(401);
      expect(uploads.size).toBe(2);
    } finally {
      release();
    }
    expect((await Promise.all(first)).map((reply) => reply.status)).toEqual([200, 200]);
    await vi.waitFor(() => expect(uploads.size).toBe(0));
  });

  /** A sign-in whose large body is still arriving from this address, so it keeps its place. */
  function arriving(ip: string) {
    const request = httpRequest(`${t.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        origin: t.config.webOrigin,
        'content-type': 'application/json',
        'content-length': 512 * 1024,
        'x-wp-internal': t.config.internalApiSecret,
        'x-wp-client-ip': ip,
      },
    });
    request.on('error', () => {});
    request.write('{"email":"');
    return request;
  }

  it('refuses a large body of a stranger clearly while others are served and uploads pass', async () => {
    const w = await paidWedding();
    const data = await picture();
    const held = ['198.51.100.1', '198.51.100.2', '198.51.100.3', '198.51.100.4'].map(arriving);
    try {
      await vi.waitFor(() => expect(bodies.size).toBe(4));
      const stranger = new Client(t.url, t.config, { ip: '203.0.113.5' });
      const large = await stranger.post<{ error?: { code: string; details?: unknown } }>(
        '/auth/login',
        { email: `${'x'.repeat(200 * 1024)}@example.test`, password: 'correct-horse-battery' },
      );
      expect(large.status).toBe(503);
      expect(large.headers.get('retry-after')).toBe('5');
      expect(large.body.error).toMatchObject({ code: 'unavailable', details: { retryAfter: 5 } });
      const small = await stranger.post<{ error?: { code: string } }>('/auth/login', {
        email: 'nobody@example.test',
        password: 'correct-horse-battery',
      });
      expect(small.body.error?.code).toBe('invalid_credentials');
      expect((await stranger.get('/health')).status).toBe(200);
      const photo = await upload(t, w.f.client, `${w.f.base}/site/media`, data, {
        target: 'gallery',
      });
      expect(photo.status).toBe(200);
      expect(bodies.size).toBe(4);
    } finally {
      for (const request of held) request.destroy();
    }
    await vi.waitFor(() => expect(bodies.size).toBe(0));
  });

  it('a studio logo goes with the scan when the process dies', async () => {
    const s = await studio(t);
    const user = await t.db.user.findUniqueOrThrow({ where: { id: s.userId } });
    const data = await picture();
    const setLogo = () => t.app.get(BrandService).setLogo(s.studioId, user, data);
    await setLogo();
    await dieAfterUpload(setLogo);
    expect(await under(`studios/${s.studioId}/`)).toHaveLength(2);
    await scan();
    // The one in use stays.
    expect(await under(`studios/${s.studioId}/`)).toHaveLength(1);
    expect(await orphans(t)).toEqual([]);
  });
});

import {
  Body,
  Controller,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
  type RawBodyRequest,
} from '@nestjs/common';
import { testDatabaseUrl } from '@wp/config/runtime';
import { createDb, Prisma, type Db } from '@wp/db';
import type { Request } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Authenticated } from '../../src/access/decorators.js';
import { boundedUpload } from '../../src/common/bounded-upload.js';
import { JobRegistry } from '../../src/infra/job-registry.js';
import { Queues } from '../../src/infra/queues.js';
import { DB } from '../../src/infra/tokens.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
import type { FakePayments } from '../../src/providers/payments/fake.js';
import { startTestApp, type Client, type TestApp } from './harness.js';

const THRESHOLD_MS = 250;
const PAUSE_S = 0.4;
const secret = (name: string) => `zz-secret-${name}-${crypto.randomUUID().slice(0, 8)}`;

let db: Db;
/** Slow by itself, whatever the rest of the database does. */
const sleepy = (mark: string) =>
  db.$queryRaw`SELECT pg_sleep(${PAUSE_S})::text AS slept, ${mark}::text AS mark,
    (SELECT count(*)::int FROM "Household") AS n`;

@Controller('slow-probe')
class SlowProbeController {
  @Authenticated()
  @Post('json')
  async json(@Body() body: { mark: string }, @Req() request: Request) {
    await sleepy(body.mark);
    return { id: String(request.id) };
  }

  @Authenticated()
  @Post('upload')
  @UseInterceptors(boundedUpload('file', { limits: { files: 1, fields: 1 } }))
  async upload(
    @UploadedFile() file: { originalname: string },
    @Req() request: RawBodyRequest<Request>,
  ) {
    await sleepy(file.originalname);
    return { id: String(request.id) };
  }
}

type Line = Record<string, unknown>;
let t: TestApp;
let text = '';
let plain: Db;
let client: Client;
const lines = (): Line[] =>
  text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Line);
const slowLines = () => lines().filter((line) => line.msg === 'Slow query');
const since = (count: number) => slowLines().slice(count);
const FIELDS = ['level', 'time', 'pid', 'hostname', 'msg', 'query', 'ms', 'failed', 'reqId', 'job'];

beforeAll(async () => {
  t = await startTestApp({
    controllers: [SlowProbeController],
    env: { SLOW_QUERY_MS: String(THRESHOLD_MS), LOG_LEVEL: 'info' },
    log: (line) => {
      text += line;
    },
  });
  db = t.app.get<Db>(DB);
  plain = createDb({ url: testDatabaseUrl(), maxConnections: 2 });
  client = t.client();
  await client.register(`slow-${crypto.randomUUID()}@example.test`);
});
afterAll(async () => {
  await plain?.$disconnect();
  await t?.close();
});

/** Holds an exclusive lock on the table from a client that logs nothing, while `work` runs. */
async function whileLocked<T>(table: string, work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const isLocked = new Promise<void>((resolve) => (locked = resolve));
  const holder = plain.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`LOCK TABLE "${table}" IN ACCESS EXCLUSIVE MODE`);
      locked();
      await released;
    },
    { timeout: 10_000 },
  );
  await isLocked;
  // A Prisma promise starts its query only once something waits on it.
  const running = Promise.resolve(work());
  await new Promise((resolve) => setTimeout(resolve, PAUSE_S * 1000));
  release();
  await holder;
  return running;
}

async function upload(name: string) {
  const form = new FormData();
  form.set('file', new Blob([new TextEncoder().encode(secret('file'))]), name);
  const response = await fetch(`${t.url}/api/v1/slow-probe/upload`, {
    method: 'POST',
    headers: {
      origin: t.config.webOrigin,
      'x-csrf-token': client.csrf ?? '',
      cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
    },
    body: form,
  });
  return { status: response.status, body: (await response.json()) as { id: string } };
}

describe('a slow query in a request', () => {
  it('carries the number of its request, the guard’s own query included', async () => {
    const before = slowLines().length;
    const reply = await whileLocked('Session', () =>
      client.post<{ id: string }>('/slow-probe/json', { mark: secret('json') }),
    );
    expect(reply.status).toBe(201);
    const found = since(before);
    expect(found.some((line) => String(line.query).startsWith('Session.'))).toBe(true);
    expect(found.some((line) => line.query === 'select:Household')).toBe(true);
    expect(found.every((line) => line.reqId === reply.body.id)).toBe(true);
  });

  it('keeps two requests at once apart', async () => {
    const before = slowLines().length;
    const replies = await Promise.all([
      client.post<{ id: string }>('/slow-probe/json', { mark: secret('one') }),
      client.post<{ id: string }>('/slow-probe/json', { mark: secret('two') }),
    ]);
    const ids = replies.map((reply) => reply.body.id);
    expect(new Set(ids).size).toBe(2);
    expect(
      since(before)
        .map((line) => line.reqId)
        .sort(),
    ).toEqual([...ids].sort());
  });

  it('carries it after a multipart upload has been read', async () => {
    const before = slowLines().length;
    const reply = await upload(`${secret('name')}.bin`);
    expect(reply.status).toBe(201);
    expect(since(before)).toEqual([
      expect.objectContaining({ query: 'select:Household', reqId: reply.body.id }),
    ]);
  });

  it('carries it through a signed webhook, read as a raw body', async () => {
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const { rawBody, headers } = fake.sign('probe.event', { note: secret('webhook') });
    const before = slowLines().length;
    const reply = await whileLocked('WebhookEvent', () =>
      t.client({ origin: null }).request('POST', '/billing/webhooks/fake', rawBody.toString(), {
        ...headers,
        'content-type': 'application/json',
      }),
    );
    expect(reply.status).toBe(200);
    const request = lines().find(
      (line) => (line.req as { url?: string } | undefined)?.url === '/api/v1/billing/webhooks/fake',
    );
    const reqId = (request!.req as { id: string }).id;
    expect(since(before)).toEqual([
      expect.objectContaining({ query: 'WebhookEvent.createMany', reqId }),
    ]);
  });
});

describe('a slow query elsewhere', () => {
  it('carries queue and job name in the worker, never the id or the data', async () => {
    const mark = secret('job');
    t.app.get(JobRegistry).register('pdf', 'slow-probe', async (data) => {
      await sleepy((data as { mark: string }).mark);
    });
    const before = slowLines().length;
    await t.app.get(Queues).add('pdf', 'slow-probe', { mark });
    for (let i = 0; i < 100 && since(before).length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(since(before)).toEqual([
      expect.objectContaining({ query: 'select:Household', job: 'pdf:slow-probe' }),
    ]);
    expect(since(before)[0]).not.toHaveProperty('reqId');
  });

  it('measures inside interactive and batch transactions, which behave as before', async () => {
    let before = slowLines().length;
    const count = await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT pg_sleep(${PAUSE_S})::text FROM "Plan" LIMIT 1`;
        return tx.plan.count();
      },
      { timeout: 10_000, maxWait: 5_000, isolationLevel: 'Serializable' },
    );
    expect(count).toBeGreaterThan(0);
    expect(since(before).map((line) => line.query)).toEqual(['select:Plan']);
    expect(since(before)[0]).not.toHaveProperty('reqId');

    const failure = new Error('undo');
    const caught = await db
      .$transaction(async (tx) => {
        await tx.studioSubscription.deleteMany({});
        throw failure;
      })
      .catch((error: unknown) => error);
    expect(caught).toBe(failure);

    before = slowLines().length;
    const [slept, plans] = await db.$transaction([
      db.$queryRaw<{ slept: string }[]>`SELECT pg_sleep(${PAUSE_S})::text AS slept`,
      db.plan.count(),
    ]);
    expect([slept, plans]).toEqual([[{ slept: '' }], count]);
    // A batch ends as a whole, so each of its queries reports the same time.
    const batch = since(before);
    expect(batch.map((line) => line.query).sort()).toEqual(['Plan.count', 'select']);
    expect(batch[0]!.ms).toBe(batch[1]!.ms);
  });

  it('names every call form from Prisma as it arrives from the real client', async () => {
    const before = slowLines().length;
    const mark = secret('arg');
    await whileLocked('Plan', () => db.plan.findMany({ where: { key: mark } }));
    await db.$queryRaw(Prisma.sql`SELECT pg_sleep(${PAUSE_S})::text, ${mark}::text AS "Guest"`);
    await db.$queryRawUnsafe(`SELECT pg_sleep(${PAUSE_S})::text, $1::text AS "Plan"`, mark);
    await db.$queryRaw`SELECT pg_sleep(${PAUSE_S})::text AS slept,
      (SELECT id FROM "Wedding" WHERE id = ${mark} FOR UPDATE) AS locked`;
    // The sleep comes first, so the database refuses the value only after the threshold.
    const caught =
      await db.$queryRaw`SELECT (pg_sleep(${PAUSE_S})::text || ${secret('error')})::int`.catch(
        (error: unknown) => error,
      );
    expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(String((caught as Error).message)).toContain('zz-secret-error');
    expect(since(before).map(({ query, failed }) => ({ query, failed }))).toEqual([
      { query: 'Plan.findMany', failed: undefined },
      { query: 'select:Guest', failed: undefined },
      { query: 'raw-unsafe', failed: undefined },
      { query: 'lock:Wedding', failed: undefined },
      { query: 'select', failed: true },
    ]);
  });

  it('wrote nothing but the allowed fields and no striking value, within the limit', () => {
    expect(slowLines().length).toBeGreaterThan(10);
    for (const line of slowLines()) {
      expect(Object.keys(line).filter((key) => !FIELDS.includes(key))).toEqual([]);
      expect(Number.isInteger(line.ms) && (line.ms as number) >= THRESHOLD_MS).toBe(true);
    }
    expect(lines().some((line) => line.msg === 'Slow queries left out')).toBe(false);
    expect(text).not.toContain('zz-secret');
  });
});

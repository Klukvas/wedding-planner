import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { Body, Controller, Get, Module, Post, Req, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { INTERNAL_AUTH_HEADER, INTERNAL_IP_HEADER } from '@wp/config/runtime';
import type { Request } from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BODY_DEADLINES,
  BODY_PLACES,
  bodies,
  bodyAdmission,
  deadlineMs,
  type BodyDeadlines,
} from '../../src/common/body-admission.js';
import { UploadPool } from '../../src/common/bounded-upload.js';
import { ErrorFilter } from '../../src/common/error.filter.js';
import type { Logger } from '../../src/common/logger.js';

const SECRET = 'test-internal-secret';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

let handlerGate = gate();
let parsed = 0;
let seen: unknown[] = [];

@Controller()
class Saves {
  /** Keeps every parsed body until the gate opens. */
  @Post('save')
  async save(@Body() body: unknown, @Req() request: Request) {
    parsed++;
    seen.push(request.body);
    await handlerGate.wait;
    return { ok: Boolean(body) };
  }

  @Post('echo')
  echo() {
    return { ok: true };
  }

  @Post('broken')
  broken() {
    throw new Error('handler failed');
  }

  @Get('ping')
  ping() {
    return { ok: true };
  }
}

@Module({ controllers: [Saves] })
class SaveModule {}

const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger;
let app: INestApplication;
let port: number;

async function start(...admission: Parameters<typeof bodyAdmission>) {
  const nest = await NestFactory.create<NestExpressApplication>(SaveModule, {
    logger: false,
    abortOnError: false,
    rawBody: true,
  });
  // The order of bootstrap.ts.
  nest.use(bodyAdmission(...admission));
  nest.useBodyParser('json', { limit: '1mb' });
  nest.useGlobalFilters(new ErrorFilter(quiet, { capture: vi.fn() }));
  await nest.listen(0, '127.0.0.1');
  return { nest, port: Number(new URL(await nest.getUrl()).port) };
}

beforeAll(async () => {
  ({ nest: app, port } = await start(SECRET));
});
afterAll(() => app.close());
afterEach(async () => {
  handlerGate.open();
  await until(() => bodies.size === 0);
  handlerGate = gate();
  parsed = 0;
  seen = [];
});

async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A JSON body of about this many bytes. */
const json = (bytes: number) => JSON.stringify({ text: 'x'.repeat(bytes) });
const LARGE = json(100 * 1024);

/** As the proxy sends it: the secret next to the address of the browser. */
const from = (ip: string) => ({ [INTERNAL_AUTH_HEADER]: SECRET, [INTERNAL_IP_HEADER]: ip });

interface Answer {
  status: number;
  retry: string | null;
  body: { error?: { code: string; details?: unknown } };
}

async function post(path: string, body: string, headers: Record<string, string> = {}, at = port) {
  const res = await fetch(`http://127.0.0.1:${at}/${path}`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headers },
  });
  return {
    status: res.status,
    retry: res.headers.get('retry-after'),
    body: (await res.json()) as Answer['body'],
  };
}

/** A request whose body is written by the test, piece by piece. */
function open(
  headers: Record<string, string | number>,
  at = port,
): {
  req: ClientRequest;
  answer: Promise<IncomingMessage>;
} {
  const req = httpRequest({
    host: '127.0.0.1',
    port: at,
    method: 'POST',
    path: '/save',
    headers: { 'content-type': 'application/json', ...headers },
  });
  const answer = new Promise<IncomingMessage>((resolve, reject) => {
    req.on('response', resolve);
    req.on('error', reject);
  });
  return { req, answer };
}

const refusal = {
  status: 503,
  retry: '5',
  body: { error: { code: 'unavailable', details: { retryAfter: 5 } } },
};

describe('large bodies in flight', () => {
  it('parses four at once, refuses the rest and still serves small requests', async () => {
    const held = Array.from({ length: 4 }, (_, i) => post('save', LARGE, from(`198.51.100.${i}`)));
    await until(() => parsed === 4);
    const refused = await Promise.all(
      Array.from({ length: 6 }, (_, i) => post('save', LARGE, from(`203.0.113.${i}`))),
    );
    for (const answer of refused) expect(answer).toMatchObject(refusal);
    expect(bodies.size).toBe(4);
    expect(parsed).toBe(4);
    // A small body and a body-less request need no place.
    const small = post('save', json(1024), from('203.0.113.50'));
    await until(() => parsed === 5);
    const ping = await fetch(`http://127.0.0.1:${port}/ping`);
    expect(ping.status).toBe(200);
    handlerGate.open();
    expect((await Promise.all([...held, small])).map((answer) => answer.status)).toEqual([
      201, 201, 201, 201, 201,
    ]);
    await until(() => bodies.size === 0);
  });

  it('gives one address two of them', async () => {
    const mine = Array.from({ length: 2 }, () => post('save', LARGE, from('198.51.100.7')));
    await until(() => parsed === 2);
    expect(await post('save', LARGE, from('198.51.100.7'))).toMatchObject(refusal);
    expect(bodies.heldBy('198.51.100.7')).toBe(2);
    // Another visitor is not locked out by the first.
    const other = post('save', LARGE, from('198.51.100.8'));
    await until(() => parsed === 3);
    handlerGate.open();
    expect((await Promise.all([...mine, other])).map((answer) => answer.status)).toEqual([
      201, 201, 201,
    ]);
  });

  it('counts a forged address as the connection it came from', async () => {
    const forged = (ip: string) => ({ [INTERNAL_AUTH_HEADER]: 'guess', [INTERNAL_IP_HEADER]: ip });
    const held = [
      post('save', LARGE, forged('192.0.2.1')),
      post('save', LARGE, forged('192.0.2.2')),
    ];
    await until(() => parsed === 2);
    expect(await post('save', LARGE, forged('192.0.2.3'))).toMatchObject(refusal);
    expect(bodies.heldBy('127.0.0.1')).toBe(2);
    handlerGate.open();
    await Promise.all(held);
  });

  it('counts a body sent in chunks, without a length', async () => {
    const chunked = Array.from({ length: 2 }, () => open(from('198.51.100.9')));
    for (const { req } of chunked) req.write('{"text":"');
    await until(() => bodies.size === 2);
    expect(await post('echo', json(10), from('198.51.100.9'))).toMatchObject({ status: 201 });
    const third = open(from('198.51.100.9'));
    third.req.write('{');
    third.req.end('}');
    expect((await third.answer).statusCode).toBe(503);
    for (const { req } of chunked) req.end('x"}');
    handlerGate.open();
    expect(
      (await Promise.all(chunked.map(({ answer }) => answer))).map((r) => r.statusCode),
    ).toEqual([201, 201]);
  });

  it('holds a place while a slow body arrives and serves it at the end', async () => {
    const body = LARGE;
    const slow = open({ ...from('198.51.100.10'), 'content-length': Buffer.byteLength(body) });
    for (let at = 0; at < body.length; at += 20 * 1024) {
      slow.req.write(body.slice(at, at + 20 * 1024));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(bodies.size).toBe(1);
    }
    slow.req.end();
    await until(() => parsed === 1);
    handlerGate.open();
    expect((await slow.answer).statusCode).toBe(201);
  });

  it('leaves multipart bodies to the upload places, unread', async () => {
    const form = new FormData();
    form.set('file', new Blob([Buffer.alloc(200 * 1024, 1)]), 'photo.jpg');
    const take = vi.spyOn(bodies, 'take');
    handlerGate.open();
    const res = await fetch(`http://127.0.0.1:${port}/save`, { method: 'POST', body: form });
    expect(res.status).toBe(201);
    expect(take).not.toHaveBeenCalled();
    take.mockRestore();
    // No parser read it: a JSON route sees nothing of the file.
    expect(seen).toHaveLength(1);
    expect(seen[0] ?? {}).toEqual({});
  });

  it('refuses a body longer than the parser takes as too large, even with every place held', async () => {
    const held = Array.from({ length: 4 }, (_, i) =>
      post('save', LARGE, from(`198.51.100.${30 + i}`)),
    );
    await until(() => parsed === 4);
    const take = vi.spyOn(bodies, 'take');
    const huge = await post('save', json(2 * 1024 * 1024), from('198.51.100.40'));
    expect(huge).toMatchObject({ status: 413, body: { error: { code: 'payload_too_large' } } });
    expect(take).not.toHaveBeenCalled();
    take.mockRestore();
    expect(bodies.size).toBe(4);
    handlerGate.open();
    await Promise.all(held);
  });

  it('counts any other multipart type like JSON', async () => {
    const held = Array.from({ length: 2 }, () =>
      post('save', LARGE, { ...from('198.51.100.11'), 'content-type': 'multipart/mixed' }),
    );
    await until(() => bodies.size === 2);
    expect(await post('save', LARGE, from('198.51.100.11'))).toMatchObject(refusal);
    handlerGate.open();
    await Promise.all(held);
  });
});

describe('a place goes back', () => {
  const taken = () => vi.spyOn(bodies, 'take');
  afterEach(() => vi.restoreAllMocks());

  it('after a success', async () => {
    const take = taken();
    handlerGate.open();
    expect((await post('save', LARGE, from('198.51.100.20'))).status).toBe(201);
    expect(take).toHaveBeenCalledOnce();
    await until(() => bodies.size === 0);
  });

  it('after an error in the handler', async () => {
    const take = taken();
    expect((await post('broken', LARGE, from('198.51.100.21'))).status).toBe(500);
    expect(take).toHaveBeenCalledOnce();
    await until(() => bodies.size === 0);
  });

  it('after a body the parser refuses', async () => {
    const take = taken();
    const broken = await post('save', `{${'x'.repeat(100 * 1024)}`, from('198.51.100.22'));
    expect(broken).toMatchObject({ status: 400, body: { error: { code: 'bad_request' } } });
    // Past the parser's limit by its length alone: no place is taken (see above).
    const huge = await post('save', json(2 * 1024 * 1024), from('198.51.100.22'));
    expect(huge).toMatchObject({ status: 413, body: { error: { code: 'payload_too_large' } } });
    expect(take).toHaveBeenCalledTimes(1);
    await until(() => bodies.size === 0);
  });

  it('when the browser leaves half way', async () => {
    const leaving = open({ ...from('198.51.100.23'), 'content-length': 200 * 1024 });
    leaving.answer.catch(() => {});
    leaving.req.write('{"text":"' + 'x'.repeat(50 * 1024));
    await until(() => bodies.size === 1);
    leaving.req.destroy();
    await until(() => bodies.size === 0);
    expect(parsed).toBe(0);
  });
});

describe('the time a body may take', () => {
  const sent = (headers: Record<string, string>) =>
    ({ headers, is: () => false }) as unknown as Request;
  const length = (bytes: number) => sent({ 'content-length': String(bytes) });

  it('keeps 50 s for a small body', () => {
    expect(deadlineMs(length(1024))).toBe(50_000);
    expect(deadlineMs(length(64 * 1024))).toBe(50_000);
  });

  it('gives a counted body 10 s plus its length at 32 KiB/s, at most 50 s', () => {
    expect(deadlineMs(length(64 * 1024 + 32 * 1024))).toBe(13_000);
    expect(deadlineMs(length(1024 * 1024))).toBe(42_000);
    expect(deadlineMs(length(2 * 1024 * 1024))).toBe(50_000);
  });

  it('gives a body without a length 20 s', () => {
    expect(deadlineMs(sent({ 'transfer-encoding': 'chunked' }))).toBe(20_000);
  });

  it('still lets an honest 1 MiB save arrive at 256 kbit/s', () => {
    const needed = ((1024 * 1024 * 8) / 256_000) * 1000;
    expect(deadlineMs(length(1024 * 1024))).toBeGreaterThan(needed);
    expect(BODY_DEADLINES.maxMs).toBe(50_000);
  });
});

describe('a body still arriving at the deadline', () => {
  // Short times of the same shape: a counted 100 KiB body gets about 250 ms, a small one 600 ms.
  const SHORT: BodyDeadlines = {
    smallMs: 600,
    baseMs: 150,
    bytesPerSecond: 1024 * 1024,
    maxMs: 400,
    unknownLengthMs: 200,
  };
  const isDeadline = (ms: unknown) =>
    typeof ms === 'number' && ms >= SHORT.unknownLengthMs && ms <= SHORT.smallMs;
  const DEADLINE = SHORT.smallMs;
  const pool = new UploadPool(BODY_PLACES);
  let timed: INestApplication;
  let at: number;
  beforeAll(async () => {
    ({ nest: timed, port: at } = await start(SECRET, pool, SHORT));
  });
  afterAll(() => timed.close());
  afterEach(async () => {
    vi.restoreAllMocks();
    await until(() => pool.size === 0);
  });

  /** The deadline timers started so far, and how many of them are still pending. */
  function deadlines() {
    const set = vi.spyOn(globalThis, 'setTimeout');
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    return () => {
      const mine = set.mock.results.filter((_, i) => isDeadline(set.mock.calls[i]?.[1]));
      const pending = mine.filter(
        ({ value }) => !cleared.mock.calls.some(([timer]) => timer === value),
      );
      return { started: mine.length, pending: pending.length };
    };
  }
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const cutAfter = async (answer: Promise<IncomingMessage>, started: number) => {
    await expect(answer).rejects.toThrow();
    return Date.now() - started;
  };

  it('cuts a counted body by its length, and one without a length sooner than a small one', async () => {
    const large = open({ ...from('198.51.100.65'), 'content-length': LARGE.length }, at);
    const chunked = open(from('198.51.100.66'), at);
    const small = open({ ...from('198.51.100.67'), 'content-length': 1000 }, at);
    const started = Date.now();
    large.req.write(LARGE.slice(0, 10 * 1024));
    chunked.req.write('{"text":"');
    small.req.write('{"text":"');
    const [largeMs, chunkedMs, smallMs] = await Promise.all(
      [large, chunked, small].map(({ answer }) => cutAfter(answer, started)),
    );
    expect(largeMs).toBeGreaterThanOrEqual(240);
    expect(chunkedMs).toBeGreaterThanOrEqual(SHORT.unknownLengthMs - 20);
    expect(smallMs).toBeGreaterThanOrEqual(SHORT.smallMs - 20);
    expect(largeMs).toBeLessThan(SHORT.smallMs - 150);
    expect(chunkedMs).toBeLessThan(SHORT.smallMs - 150);
    await until(() => pool.size === 0);
    expect(parsed).toBe(0);
  });

  it('closes the connection, so the proxy answers with an error, and gives the place back', async () => {
    const large = open({ ...from('198.51.100.60'), 'content-length': LARGE.length }, at);
    const small = open({ ...from('198.51.100.61'), 'content-length': 1000 }, at);
    const started = Date.now();
    large.req.write(LARGE.slice(0, 10 * 1024));
    small.req.write('{"text":"');
    await until(() => pool.size === 1);
    await expect(large.answer).rejects.toThrow();
    await expect(small.answer).rejects.toThrow();
    expect(Date.now() - started).toBeGreaterThanOrEqual(DEADLINE - 20);
    await until(() => pool.size === 0);
    expect(parsed).toBe(0);
  });

  it('never cuts a handler whose body has arrived', async () => {
    const track = deadlines();
    const answer = post('save', LARGE, from('198.51.100.62'), at);
    await until(() => parsed === 1);
    await wait(DEADLINE * 2);
    handlerGate.open();
    expect((await answer).status).toBe(201);
    await until(() => track().pending === 0);
    expect(track().started).toBe(1);
  });

  it('leaves an upload to the proxy and its ten minutes', async () => {
    const track = deadlines();
    const upload = open({ 'content-type': 'multipart/form-data; boundary=b' }, at);
    upload.req.write(
      '--b\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\n\r\nxx',
    );
    let settled = false;
    void upload.answer.finally(() => (settled = true)).catch(() => {});
    await wait(DEADLINE * 2);
    expect(settled).toBe(false);
    handlerGate.open();
    upload.req.end('\r\n--b--\r\n');
    expect((await upload.answer).statusCode).toBe(201);
    expect(track().started).toBe(0);
  });

  it('leaves no timer behind once a request ends or its connection goes', async () => {
    const track = deadlines();
    expect((await fetch(`http://127.0.0.1:${at}/ping`)).status).toBe(200);
    expect((await post('echo', json(10), from('198.51.100.63'), at)).status).toBe(201);
    const leaving = open({ ...from('198.51.100.64'), 'content-length': 1000 }, at);
    leaving.answer.catch(() => {});
    leaving.req.write('{"text":"');
    await until(() => track().started === 2);
    leaving.req.destroy();
    await until(() => track().pending === 0);
    expect(track().started).toBe(2);
  });
});

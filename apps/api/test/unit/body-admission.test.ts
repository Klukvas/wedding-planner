import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { Body, Controller, Get, Module, Post, Req, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { INTERNAL_AUTH_HEADER, INTERNAL_IP_HEADER } from '@wp/config/runtime';
import type { Request } from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bodies, bodyAdmission } from '../../src/common/body-admission.js';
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

beforeAll(async () => {
  const nest = await NestFactory.create<NestExpressApplication>(SaveModule, {
    logger: false,
    abortOnError: false,
    rawBody: true,
  });
  // The order of bootstrap.ts.
  nest.use(bodyAdmission(SECRET));
  nest.useBodyParser('json', { limit: '1mb' });
  nest.useGlobalFilters(new ErrorFilter(quiet, { capture: vi.fn() }));
  await nest.listen(0, '127.0.0.1');
  port = Number(new URL(await nest.getUrl()).port);
  app = nest;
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

async function post(path: string, body: string, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}/${path}`, {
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
function open(headers: Record<string, string | number>): {
  req: ClientRequest;
  answer: Promise<IncomingMessage>;
} {
  const req = httpRequest({
    host: '127.0.0.1',
    port,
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
    const huge = await post('save', json(2 * 1024 * 1024), from('198.51.100.22'));
    expect(huge).toMatchObject({ status: 413, body: { error: { code: 'payload_too_large' } } });
    expect(take).toHaveBeenCalledTimes(2);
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

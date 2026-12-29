import { readdirSync, readFileSync } from 'node:fs';
import { request as httpRequest, Agent } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Controller,
  Get,
  Injectable,
  Module,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppError } from '@wp/core/errors';
import type { Request } from 'express';
import type { StorageEngine } from 'multer';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { boundedUpload, uploads } from '../../src/common/bounded-upload.js';
import { BulkWrite } from '../../src/common/bulk-write.js';
import { ErrorFilter } from '../../src/common/error.filter.js';
import type { Logger } from '../../src/common/logger.js';
import { gates } from '../../src/common/write-admission.js';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

let storageGate = gate();
let guardGate: ReturnType<typeof gate> | null = null;
let guardReached = gate();
let receiving = 0;
let mostReceiving = 0;
let multerStarts = 0;

/** Counts the files Multer has begun to read and keeps them in flight until the gate opens. */
const storage: StorageEngine = {
  _handleFile(_req, file, callback) {
    multerStarts++;
    receiving++;
    mostReceiving = Math.max(mostReceiving, receiving);
    const chunks: Buffer[] = [];
    file.stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    file.stream.on('error', callback);
    file.stream.on('end', () => {
      void storageGate.wait.then(() => {
        receiving--;
        callback(null, { size: Buffer.concat(chunks).length });
      });
    });
  },
  _removeFile(_req, _file, callback) {
    callback(null);
  },
};

/** Stands in for the access guard: the user is named by a header, a stranger has none. */
@Injectable()
class FakeAccess implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.headers['x-hold-guard'] && guardGate) {
      guardReached.open();
      await guardGate.wait;
    }
    const userId = request.headers['x-user'];
    if (typeof userId === 'string') {
      request.session = { sessionId: userId, user: { id: userId } } as Request['session'];
    }
    return true;
  }
}

@Controller()
@UseGuards(FakeAccess)
class Uploads {
  @Post('photo')
  @UseInterceptors(boundedUpload('file', { storage, limits: { fileSize: 4096, files: 1 } }))
  photo(@UploadedFile() file: { size: number } | undefined) {
    if (!file) throw new AppError('unsupported_file');
    return { size: file.size };
  }

  /** Another route draws on the same places. */
  @Post('logo')
  @UseInterceptors(boundedUpload('file', { storage, limits: { fileSize: 4096, files: 1 } }))
  logo(@UploadedFile() file: { size: number }) {
    return { size: file.size };
  }

  @Post('broken')
  @UseInterceptors(boundedUpload('file', { storage, limits: { fileSize: 4096, files: 1 } }))
  broken() {
    throw new Error('handler failed');
  }

  @Post('contract')
  @UseInterceptors(boundedUpload('file', { limits: { fileSize: 4096, files: 1 } }))
  contract(@UploadedFile() file: { buffer: Buffer } | undefined) {
    return { size: file?.buffer.length ?? 0 };
  }

  /** Reports the write places held while the handler runs. */
  @Post('counted')
  @UseInterceptors(boundedUpload('file', { storage, limits: { fileSize: 4096, files: 1 } }))
  counted() {
    return { writes: gates.writes.size, bulkIdle: gates.bulk.idle };
  }

  @Post('bulk-list')
  @BulkWrite()
  @UseInterceptors(boundedUpload('file', { storage, limits: { fileSize: 4096, files: 1 } }))
  bulkList() {
    return { writes: gates.writes.size, bulkIdle: gates.bulk.idle };
  }

  @Post('list-form')
  @BulkWrite({ list: 'ids', over: 1 })
  @UseInterceptors(boundedUpload('file', { storage, limits: { fileSize: 4096, files: 1 } }))
  listForm() {
    return { writes: gates.writes.size, bulkIdle: gates.bulk.idle };
  }

  @Get('ping')
  ping() {
    return { ok: true };
  }
}

@Module({ controllers: [Uploads], providers: [FakeAccess] })
class UploadModule {}

const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as Logger;
let app: INestApplication;
let url: string;

beforeAll(async () => {
  app = await NestFactory.create(UploadModule, { logger: false, abortOnError: false });
  app.useGlobalFilters(new ErrorFilter(quiet, { capture: vi.fn() }));
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});
afterAll(() => app.close());
afterEach(async () => {
  storageGate.open();
  guardGate?.open();
  await until(() => uploads.size === 0 && receiving === 0);
  storageGate = gate();
  guardGate = null;
  guardReached = gate();
  mostReceiving = 0;
  multerStarts = 0;
});

async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function form(bytes = 1024): FormData {
  const body = new FormData();
  body.set('file', new Blob([Buffer.alloc(bytes, 1)]), 'photo.jpg');
  return body;
}

const send = (path: string, user?: string, init: RequestInit = {}) =>
  fetch(`${url}/${path}`, {
    method: 'POST',
    body: form(),
    headers: user ? { 'x-user': user } : {},
    ...init,
  });

interface Answer {
  status: number;
  retry: string | null;
  body: { error?: { code: string; details?: unknown } };
}

async function answer(response: Promise<Response>): Promise<Answer> {
  const res = await response;
  return {
    status: res.status,
    retry: res.headers.get('retry-after'),
    body: (await res.json()) as Answer['body'],
  };
}

describe('uploads in flight', () => {
  it('holds two bodies of one user and refuses the rest before Multer starts', async () => {
    const results: Answer[] = [];
    const all = Array.from({ length: 100 }, () =>
      answer(send('photo', 'one')).then((result) => {
        results.push(result);
        return result;
      }),
    );
    // Every refusal arrives while the two accepted uploads are still held.
    await until(() => results.length === 98);
    for (const result of results) {
      expect(result).toMatchObject({
        status: 429,
        retry: '10',
        body: { error: { code: 'rate_limited', details: { retryAfter: 10 } } },
      });
    }
    expect(uploads.size).toBe(2);
    expect(uploads.heldBy('one')).toBe(2);
    expect(multerStarts).toBe(2);
    storageGate.open();
    const statuses = (await Promise.all(all)).map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(2);
    expect(mostReceiving).toBe(2);
    await until(() => uploads.size === 0);
  });

  it('holds at most sixteen bodies from fifty users together', async () => {
    const all = Array.from({ length: 100 }, (_, i) =>
      answer(send(i % 2 ? 'photo' : 'logo', `user${i % 50}`)),
    );
    await until(() => multerStarts === 16);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(uploads.size).toBe(16);
    expect(multerStarts).toBe(16);
    storageGate.open();
    const results = await Promise.all(all);
    const accepted = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status === 429);
    expect(accepted).toHaveLength(16);
    expect(refused).toHaveLength(84);
    expect(refused[0]!.body.error?.details).toEqual({ retryAfter: 10 });
    expect(mostReceiving).toBe(16);
    await until(() => uploads.size === 0);
  });

  it('counts only multipart requests of signed-in users', async () => {
    const json = await answer(
      send('contract', undefined, { body: '{}', headers: { 'content-type': 'application/json' } }),
    );
    expect(json.status).toBe(201);
    const stranger = await answer(send('photo'));
    expect(stranger).toMatchObject({ status: 401, body: { error: { code: 'unauthenticated' } } });
    expect(multerStarts).toBe(0);
    expect(uploads.size).toBe(0);
  });
});

describe('a place goes back', () => {
  it('after a success', async () => {
    storageGate.open();
    expect((await answer(send('photo', 'a'))).status).toBe(201);
    await until(() => uploads.size === 0);
  });

  it('after an error in the handler', async () => {
    storageGate.open();
    expect((await answer(send('broken', 'a'))).status).toBe(500);
    await until(() => uploads.size === 0);
  });

  it('after an oversized file', async () => {
    const result = await answer(send('contract', 'a', { body: form(8192) }));
    expect(result).toMatchObject({ status: 413, body: { error: { code: 'payload_too_large' } } });
    await until(() => uploads.size === 0);
  });

  it('when the browser leaves during the upload', async () => {
    const controller = new AbortController();
    const leaving = send('photo', 'a', { signal: controller.signal });
    await until(() => multerStarts === 1);
    expect(uploads.size).toBe(1);
    controller.abort();
    await expect(leaving).rejects.toMatchObject({ name: 'AbortError' });
    await until(() => uploads.size === 0);
  });

  it('when the browser left before the interceptor ran', async () => {
    guardGate = gate();
    const take = vi.spyOn(uploads, 'take');
    const controller = new AbortController();
    const leaving = send('photo', 'a', {
      signal: controller.signal,
      headers: { 'x-user': 'a', 'x-hold-guard': '1' },
    });
    await guardReached.wait;
    controller.abort();
    await expect(leaving).rejects.toMatchObject({ name: 'AbortError' });
    // Give the server time to see the socket close before the guard lets the request on.
    await new Promise((resolve) => setTimeout(resolve, 100));
    guardGate.open();
    await until(() => take.mock.calls.length === 1);
    await until(() => uploads.size === 0);
    expect(multerStarts).toBe(0);
    take.mockRestore();
  });
});

describe('the write place of an upload', () => {
  it('is taken only once the body has arrived', async () => {
    const sent = answer(send('counted', 'w'));
    await until(() => multerStarts === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(gates.writes.size).toBe(0);
    storageGate.open();
    expect(await sent).toMatchObject({ status: 201, body: { writes: 1, bulkIdle: true } });
    expect(gates.writes.size).toBe(0);
  });

  it('also takes a shared place on a bulk route', async () => {
    storageGate.open();
    const result = await answer(send('bulk-list', 'w'));
    expect(result).toMatchObject({ status: 201, body: { writes: 1, bulkIdle: false } });
    expect(gates.bulk.idle).toBe(true);
  });

  it('counts the items of a list route in the fields Multer has read', async () => {
    storageGate.open();
    const withIds = (ids: string[]) => {
      const body = form();
      ids.forEach((id, i) => body.set(`ids[${i}]`, id));
      return answer(send('list-form', 'w', { body }));
    };
    expect(await withIds(['a'])).toMatchObject({ status: 201, body: { bulkIdle: true } });
    expect(await withIds(['a', 'b'])).toMatchObject({ status: 201, body: { bulkIdle: false } });
  });

  it('is left to the global admission for a JSON body', async () => {
    const json = await answer(
      send('counted', 'w', { body: '{}', headers: { 'content-type': 'application/json' } }),
    );
    expect(json).toMatchObject({ status: 201, body: { writes: 0 } });
  });
});

// A bare Multer interceptor reads the whole body with no bound, so no route may use one directly.
it('leaves Multer to boundedUpload() alone', () => {
  const src = fileURLToPath(new URL('../../src', import.meta.url));
  const multer =
    /\b(File|Files|FileFields|AnyFiles|NoFiles)Interceptor\b|^import (?!type\b)[^;]*from ['"]multer['"]|require\(['"]multer['"]\)/m;
  const found = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.[cm]?[jt]s$/.test(name) && name !== join('common', 'bounded-upload.ts'))
    .filter((name) => multer.test(readFileSync(join(src, name), 'utf8')));
  expect(found).toEqual([]);
});

it('serves the next request on the same connection after a refusal', async () => {
  const held = [send('photo', 'k'), send('photo', 'k')];
  await until(() => multerStarts === 2);
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const body = Buffer.concat([
      Buffer.from('--b\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\n\r\n'),
      Buffer.alloc(2 * 1024 * 1024, 7),
      Buffer.from('\r\n--b--\r\n'),
    ]);
    const refused = await raw(agent, 'POST', '/photo', body, {
      'content-type': 'multipart/form-data; boundary=b',
      'x-user': 'k',
    });
    expect(refused.status).toBe(429);
    const next = await raw(agent, 'GET', '/ping');
    expect(next).toMatchObject({ status: 200, reused: true, body: '{"ok":true}' });
    expect(multerStarts).toBe(2);
  } finally {
    agent.destroy();
    storageGate.open();
    await Promise.all(held);
  }
});

function raw(
  agent: Agent,
  method: string,
  path: string,
  body?: Buffer,
  headers: Record<string, string> = {},
): Promise<{ status: number; reused: boolean; body: string }> {
  const { port } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, agent, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      // The refusal can arrive before the body is sent; the socket is free only after both.
      const sent = new Promise((done) =>
        req.writableFinished ? done(null) : req.once('finish', done),
      );
      res.on('end', () => {
        void sent.then(() =>
          resolve({ status: res.statusCode!, reused: req.reusedSocket, body: text }),
        );
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

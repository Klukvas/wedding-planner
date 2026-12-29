import { EventEmitter } from 'node:events';
import { RequestMethod, UseInterceptors, type ExecutionContext, type Type } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { defer, lastValueFrom, type Observable } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { boundedUpload } from '../../src/common/bounded-upload.js';
import { BULK_WRITE_KEY, BulkWrite, ORDINARY, type BulkRule } from '../../src/common/bulk-write.js';
import {
  admit,
  createGates,
  gates,
  keyOf,
  WriteAdmission,
  type Gates,
} from '../../src/common/write-admission.js';
import { FEATURE_MODULES } from '../../src/modules/index.js';

/** Stands in for the response: the browser can leave before the answer goes out. */
class FakeResponse extends EventEmitter {
  closed = false;
  writableFinished = false;

  leave(): void {
    this.closed = true;
    this.emit('close');
  }
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Handlers that note when they start and finish only when released by name. */
function handlers() {
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const fail = new Map<string, (error: Error) => void>();
  const handler = (name: string) => (): Observable<unknown> =>
    defer(async () => {
      started.push(name);
      await new Promise<void>((resolve, reject) => {
        release.set(name, resolve);
        fail.set(name, reject);
      });
      return name;
    });
  return {
    started,
    end: (name: string) => release.get(name)!(),
    fail: (name: string) => fail.get(name)!(new Error('handler failed')),
    handler,
  };
}

interface Send {
  bulk?: boolean;
  response?: FakeResponse;
}

function sender(g: Gates = createGates()) {
  const h = handlers();
  const send = (
    key: string,
    name: string,
    { bulk = false, response = new FakeResponse() }: Send = {},
  ) => lastValueFrom(admit(key, bulk, response as never, h.handler(name), g));
  return { g, h, send };
}

const busy = {
  status: 429,
  code: 'rate_limited',
  details: { retryAfter: 2 },
};

describe("one person's writes", () => {
  it('run three at a time and the rest in the order they came', async () => {
    const { h, send } = sender();
    const all = ['a0', 'a1', 'a2', 'a3', 'a4'].map((name) => send('user:a', name));
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2']);
    h.end('a1');
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'a3']);
    h.end('a0');
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
    for (const name of ['a2', 'a3', 'a4']) h.end(name);
    await expect(Promise.all(all)).resolves.toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
  });

  it("leave another person's write to start at once", async () => {
    const { h, send } = sender();
    const mine = ['a0', 'a1', 'a2', 'a3'].map((name) => send('user:a', name));
    const theirs = send('user:b', 'b0');
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'b0']);
    h.end('b0');
    await expect(theirs).resolves.toBe('b0');
    for (const name of ['a0', 'a1', 'a2']) h.end(name);
    await settle();
    h.end('a3');
    await Promise.all(mine);
  });

  it('give the place back after a success and after a failure', async () => {
    const { g, h, send } = sender();
    const first = ['a0', 'a1', 'a2'].map((name) => send('user:a', name));
    const waiting = ['a3', 'a4'].map((name) => send('user:a', name));
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2']);
    h.end('a0');
    h.fail('a1');
    await expect(first[0]).resolves.toBe('a0');
    await expect(first[1]).rejects.toThrow('handler failed');
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
    for (const name of ['a2', 'a3', 'a4']) h.end(name);
    await Promise.all([first[2], ...waiting]);
    expect(g.writes.size).toBe(0);
  });

  it('never start one whose browser left while it waited, and hand its turn on', async () => {
    const { g, h, send } = sender();
    const running = ['a0', 'a1', 'a2'].map((name) => send('user:a', name));
    const response = new FakeResponse();
    const left = send('user:a', 'gone', { response });
    const next = send('user:a', 'next');
    await settle();
    response.leave();
    await expect(left).rejects.toMatchObject({ code: 'bad_request' });
    h.end('a0');
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'next']);
    for (const name of ['a1', 'a2', 'next']) h.end(name);
    await Promise.all([...running, next]);
    expect(h.started).not.toContain('gone');
    expect(g.writes.size).toBe(0);
  });

  it('never start one whose browser had already left', async () => {
    const { g, h, send } = sender();
    const response = new FakeResponse();
    response.closed = true;
    await expect(send('user:a', 'gone', { response })).rejects.toMatchObject({
      code: 'bad_request',
    });
    expect(h.started).toEqual([]);
    expect(g.writes.size).toBe(0);
  });

  it('keep the place of a running write whose browser left until its handler ends', async () => {
    const { h, send } = sender();
    const response = new FakeResponse();
    const running = [
      send('user:a', 'a0', { response }),
      send('user:a', 'a1'),
      send('user:a', 'a2'),
    ];
    const waiting = send('user:a', 'a3');
    await settle();
    response.leave();
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2']);
    h.end('a0');
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'a3']);
    for (const name of ['a1', 'a2', 'a3']) h.end(name);
    await Promise.all([...running, waiting]);
  });

  it('refuse the write after 3 running and 250 waiting with "try again in 2 s"', async () => {
    const { h, send } = sender();
    const all = Array.from({ length: 253 }, (_, i) => send('user:a', `a${i}`));
    await settle();
    await expect(send('user:a', 'over')).rejects.toMatchObject(busy);
    expect(h.started).toHaveLength(3);
    // Each finished write starts the next one, so ending them in order drains the line.
    for (let i = 0; i < 253; i++) {
      await settle();
      h.end(`a${i}`);
    }
    await Promise.all(all);
    expect(h.started).not.toContain('over');
  });

  it('are forgotten once nothing of theirs runs or waits', async () => {
    const { g, h, send } = sender();
    const a = send('user:a', 'a');
    const b = send('household:b', 'b');
    await settle();
    expect(g.writes.size).toBe(2);
    h.end('a');
    await a;
    expect(g.writes.size).toBe(1);
    h.end('b');
    await b;
    expect(g.writes.size).toBe(0);
  });
});

describe('bulk writes', () => {
  it('run four at a time across all accounts and the rest in order', async () => {
    const { h, send } = sender();
    const all = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'].map((name) =>
      send(`user:${name}`, name, { bulk: true }),
    );
    await settle();
    expect(h.started).toEqual(['p0', 'p1', 'p2', 'p3']);
    h.end('p2');
    await settle();
    expect(h.started).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
    for (const name of ['p0', 'p1', 'p3', 'p4']) h.end(name);
    await settle();
    h.end('p5');
    await Promise.all(all);
  });

  it('leave ordinary writes, even of the same person, to start at once', async () => {
    const { h, send } = sender();
    const bulk = ['a0', 'a1', 'b0', 'b1', 'c0'].map((name) =>
      send(`user:${name[0]}`, name, { bulk: true }),
    );
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'b0', 'b1']);
    const ordinary = [
      send('user:d', 'd-save'),
      send('user:a', 'a-save'),
      send('household:g', 'rsvp'),
    ];
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'b0', 'b1', 'd-save', 'a-save', 'rsvp']);
    for (const name of ['d-save', 'a-save', 'rsvp', 'a0', 'a1', 'b0', 'b1']) h.end(name);
    await settle();
    h.end('c0');
    await Promise.all([...bulk, ...ordinary]);
  });

  it('are waited for in the person’s own line first, so a waiting person holds no shared place', async () => {
    const { h, send } = sender();
    const mine = ['a0', 'a1', 'a2', 'a3', 'a4'].map((name) => send('user:a', name, { bulk: true }));
    const theirs = send('user:b', 'b0', { bulk: true });
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'b0']);
    for (const name of ['b0', 'a0', 'a1']) h.end(name);
    await settle();
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'b0', 'a3', 'a4']);
    for (const name of ['a2', 'a3', 'a4']) h.end(name);
    await Promise.all([...mine, theirs]);
  });

  it('refuse the bulk write after 4 running and 64 waiting with "try again in 2 s"', async () => {
    const { g, h, send } = sender();
    const all = Array.from({ length: 68 }, (_, i) => send(`user:p${i}`, `p${i}`, { bulk: true }));
    await settle();
    await expect(send('user:late', 'late', { bulk: true })).rejects.toMatchObject(busy);
    // The refused person's own place came back at once.
    const save = send('user:late', 'save');
    await settle();
    expect(h.started).toEqual(['p0', 'p1', 'p2', 'p3', 'save']);
    h.end('save');
    await save;
    for (let i = 0; i < 68; i++) {
      await settle();
      h.end(`p${i}`);
    }
    await Promise.all(all);
    expect(g.writes.size).toBe(0);
    expect(g.bulk.idle).toBe(true);
  });

  it('beyond three of one person wait in the person’s own line, not refused', async () => {
    const { g, h, send } = sender();
    const theirs = ['p0', 'p1', 'p2', 'p3'].map((name) =>
      send(`user:${name}`, name, { bulk: true }),
    );
    const mine = ['a0', 'a1', 'a2', 'a3', 'a4'].map((name) => send('user:a', name, { bulk: true }));
    const outcomes = mine.map((reply) =>
      reply.then(
        () => 'done',
        () => 'refused',
      ),
    );
    await settle();
    expect(h.started).toEqual(['p0', 'p1', 'p2', 'p3']);
    for (const name of ['p0', 'p1', 'p2', 'p3']) h.end(name);
    await settle();
    expect(h.started).toEqual(['p0', 'p1', 'p2', 'p3', 'a0', 'a1', 'a2']);
    h.end('a0');
    await settle();
    expect(h.started).toContain('a3');
    for (const name of ['a1', 'a2', 'a3']) h.end(name);
    await settle();
    h.end('a4');
    expect(await Promise.all(outcomes)).toEqual(['done', 'done', 'done', 'done', 'done']);
    await Promise.all(theirs);
    expect(g.bulk.idle).toBe(true);
  });

  it('hold at most three of one person in the shared line', async () => {
    const { bulk } = createGates();
    const hold = new Promise<void>(() => {});
    const mine = [0, 1, 2].map(() => bulk.run(() => hold, undefined, 'user:a'));
    await expect(bulk.run(() => hold, undefined, 'user:a')).rejects.toMatchObject(busy);
    expect(mine).toHaveLength(3);
  });

  it('drop a waiting bulk write whose browser left, and give back both places', async () => {
    const { g, h, send } = sender();
    const running = ['p0', 'p1', 'p2', 'p3'].map((name) =>
      send(`user:${name}`, name, { bulk: true }),
    );
    const response = new FakeResponse();
    const left = send('user:a', 'gone', { bulk: true, response });
    await settle();
    response.leave();
    await expect(left).rejects.toMatchObject({ code: 'bad_request' });
    expect(g.writes.size).toBe(4);
    for (const name of ['p0', 'p1', 'p2', 'p3']) h.end(name);
    await Promise.all(running);
    expect(h.started).not.toContain('gone');
    expect(g.bulk.idle).toBe(true);
  });
});

describe('the global interceptor', () => {
  const reflector = new Reflector();
  const interceptor = new WriteAdmission(reflector);
  const rule: BulkRule = { list: ['ops', 'more'], over: 2 };
  class Routes {
    plain() {}
    @BulkWrite()
    bulk() {}
    @BulkWrite(rule)
    list() {}
    @UseInterceptors(boundedUpload('file', {}))
    upload() {}
  }
  @UseInterceptors(boundedUpload('file', {}))
  class UploadRoutes {
    upload() {}
  }
  const { plain, bulk, list, upload } = Routes.prototype;

  interface Call {
    method?: string;
    multipart?: boolean;
    session?: boolean;
    guest?: boolean;
    handler?: () => void;
    routes?: Type;
    body?: unknown;
  }

  /** Runs one request through the interceptor and reports what it held while its handler ran. */
  async function during({
    method = 'POST',
    multipart,
    session,
    guest,
    handler = plain,
    routes = Routes,
    body,
  }: Call) {
    const request = {
      method,
      body,
      is: (type: string) => (multipart && type === 'multipart/form-data' ? type : false),
      session: session ? { sessionId: 's', user: { id: 'u' } } : undefined,
      guest: guest ? { householdId: 'h' } : undefined,
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => new FakeResponse() }),
      getHandler: () => handler,
      getClass: () => routes,
    } as unknown as ExecutionContext;
    let held = { writes: -1, bulkIdle: false };
    const next = {
      handle: () =>
        defer(async () => {
          held = { writes: gates.writes.size, bulkIdle: gates.bulk.idle };
          return 'done';
        }),
    };
    await lastValueFrom(interceptor.intercept(context, next));
    return held;
  }

  it('counts the writes of signed-in people and of guest households', async () => {
    expect(await during({ session: true })).toEqual({ writes: 1, bulkIdle: true });
    expect(await during({ guest: true })).toEqual({ writes: 1, bulkIdle: true });
    expect(await during({ method: 'DELETE', session: true })).toEqual({
      writes: 1,
      bulkIdle: true,
    });
  });

  it('takes a shared place for a route marked as a bulk write', async () => {
    expect(await during({ session: true, handler: bulk })).toEqual({ writes: 1, bulkIdle: false });
  });

  it('leaves reads, uploads and requests without a caller alone', async () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(await during({ method, session: true })).toEqual({ writes: 0, bulkIdle: true });
    }
    const multipart = { multipart: true, session: true };
    expect(await during({ ...multipart, handler: upload })).toEqual({ writes: 0, bulkIdle: true });
    expect(await during({ ...multipart, handler: plain, routes: UploadRoutes })).toEqual({
      writes: 0,
      bulkIdle: true,
    });
    expect(await during({})).toEqual({ writes: 0, bulkIdle: true });
    expect(gates.writes.size).toBe(0);
  });

  it('counts a multipart write on a route that takes no upload like any other', async () => {
    const multipart = { multipart: true, session: true };
    expect(await during(multipart)).toEqual({ writes: 1, bulkIdle: true });
    expect(await during({ ...multipart, method: 'DELETE' })).toEqual({ writes: 1, bulkIdle: true });
    expect(await during({ ...multipart, guest: true, session: false })).toEqual({
      writes: 1,
      bulkIdle: true,
    });
    expect(await during({ ...multipart, handler: bulk })).toEqual({ writes: 1, bulkIdle: false });
  });

  it('counts a JSON write on an upload route here, since no upload takes its place', async () => {
    expect(await during({ session: true, handler: upload })).toEqual({ writes: 1, bulkIdle: true });
  });

  it('takes a shared place on a list route only for more items than its rule allows', async () => {
    const at = (body: unknown) => during({ session: true, handler: list, body });
    expect(await at({ ops: [1, 2] })).toEqual({ writes: 1, bulkIdle: true });
    expect(await at({ ops: [1], more: [2] })).toEqual({ writes: 1, bulkIdle: true });
    expect(await at({ ops: [1, 2, 3] })).toEqual({ writes: 1, bulkIdle: false });
    expect(await at({ ops: [1, 2], more: [3] })).toEqual({ writes: 1, bulkIdle: false });
  });

  it('counts a body of another shape on a list route as an ordinary save', async () => {
    for (const body of [undefined, null, 'ops', [1, 2, 3], { ops: 'many' }, { other: [1, 2, 3] }]) {
      expect(await during({ session: true, handler: list, body })).toEqual({
        writes: 1,
        bulkIdle: true,
      });
    }
  });

  it('names a guest by household, so the guests of one wedding do not share a line', () => {
    const user = { session: { user: { id: 'u1' } } };
    const guest = { guest: { householdId: 'h1' } };
    expect(keyOf(user as never)).toBe('user:u1');
    expect(keyOf(guest as never)).toBe('household:h1');
    expect(keyOf({} as never)).toBeUndefined();
  });
});

function controllersOf(module: unknown, seen = new Set<unknown>()): Type[] {
  if (!module || seen.has(module)) return [];
  seen.add(module);
  const read = (key: string) => (Reflect.getMetadata(key, module as object) ?? []) as unknown[];
  return [
    ...(read(MODULE_METADATA.CONTROLLERS) as Type[]),
    ...read(MODULE_METADATA.IMPORTS).flatMap((child) => controllersOf(child, seen)),
  ];
}

function writeRoutes(): { name: string; bulk: boolean; rule?: BulkRule }[] {
  const reflector = new Reflector();
  const found = [];
  for (const controller of new Set(FEATURE_MODULES.flatMap((m) => controllersOf(m)))) {
    const base = Reflect.getMetadata(PATH_METADATA, controller) as string;
    const prototype = controller.prototype as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(prototype)) {
      const handler = Object.getOwnPropertyDescriptor(prototype, key)?.value as unknown;
      if (key === 'constructor' || typeof handler !== 'function') continue;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      if (path === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
      if (method === 'GET') continue;
      const mark = reflector.getAllAndOverride<BulkRule | boolean | undefined>(BULK_WRITE_KEY, [
        handler,
        controller,
      ]);
      found.push({
        name: `${method} ${[base, path].filter((p) => p && p !== '/').join('/')}`,
        bulk: Boolean(mark),
        ...(typeof mark === 'object' && { rule: mark }),
      });
    }
  }
  return found;
}

describe('the bulk routes', () => {
  // Each one works on up to a whole guest list, hall plan or wedding. Adding one here, or taking
  // one away, is a decision about which saves wait for the shared places.
  it('are exactly these', () => {
    expect(
      writeRoutes()
        .filter((r) => r.bulk)
        .map((r) => r.name)
        .sort(),
    ).toEqual([
      'POST studios/:studioId/halls/:hallId/apply',
      'POST studios/:studioId/weddings/:weddingId/duplicate',
      'POST weddings/:weddingId/delivery/email',
      'POST weddings/:weddingId/delivery/mark-sent',
      'POST weddings/:weddingId/events/:eventId/floor/elements/bulk',
      'POST weddings/:weddingId/events/:eventId/floor/versions',
      'POST weddings/:weddingId/events/:eventId/floor/versions/:versionId/restore',
      'POST weddings/:weddingId/events/:eventId/seating/autoseat',
      'POST weddings/:weddingId/events/:eventId/seating/batch',
      'POST weddings/:weddingId/events/:eventId/seating/release-declined',
      'POST weddings/:weddingId/guests/bulk',
      'POST weddings/:weddingId/guests/import/commit',
      'POST weddings/:weddingId/guests/import/preview',
      'POST weddings/:weddingId/invite-links',
    ]);
  });

  it('count only a long list on the routes the editors use for single saves', () => {
    const rules = Object.fromEntries(
      writeRoutes().flatMap((r) => (r.rule ? [[r.name, r.rule]] : [])),
    );
    expect(rules).toEqual({
      'POST weddings/:weddingId/delivery/email': { list: 'householdIds', over: ORDINARY.rows },
      'POST weddings/:weddingId/delivery/mark-sent': { list: 'householdIds', over: ORDINARY.rows },
      'POST weddings/:weddingId/events/:eventId/floor/elements/bulk': {
        list: 'moves',
        over: ORDINARY.moves,
      },
      'POST weddings/:weddingId/events/:eventId/seating/batch': {
        list: 'ops',
        over: ORDINARY.seats,
      },
      'POST weddings/:weddingId/guests/bulk': {
        list: ['guestIds', 'householdIds'],
        over: ORDINARY.rows,
      },
    });
    // A whole table seated, a group of tables moved, one household's people.
    expect(ORDINARY).toEqual({ seats: 200, moves: 50, rows: 30 });
  });

  it('include every write route named after a bulk, batch or import', () => {
    const named = writeRoutes().filter((r) => /\b(bulk|batch|import)\b/.test(r.name));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((r) => !r.bulk).map((r) => r.name)).toEqual([]);
  });

  it('leave out the saves of one thing', () => {
    const single = [
      'PATCH weddings/:weddingId/events/:eventId/floor/elements/:elementId',
      'DELETE weddings/:weddingId/events/:eventId/floor/elements/:elementId',
      'PATCH weddings/:weddingId/settings',
      'PATCH weddings/:weddingId/households/:householdId',
      'POST weddings/:weddingId/events/:eventId/seating/at-table',
      'PUT guest/:publicId/rsvp',
    ];
    const routes = writeRoutes();
    for (const name of single) {
      expect(routes.find((r) => r.name === name)).toEqual({ name, bulk: false });
    }
  });
});

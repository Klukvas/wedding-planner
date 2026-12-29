import type { ElementDto, ElementResultDto } from '@wp/core/contracts/floor';
import { testDatabaseUrl } from '@wp/config/runtime';
import { createDb } from '@wp/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lockWedding } from '../../src/infra/transaction.js';
import {
  addHousehold,
  couple,
  linkOf,
  nextIp,
  openLink,
  wizardInput,
  type Fixture,
  type Guest,
} from './fixtures.js';
import { ORDINARY } from '../../src/common/bulk-write.js';
import { addElement, assign, buyFull, createScene, ifMatch, seatAt } from './floor-fixtures.js';
import { startTestApp, type Client, type Reply, type TestApp } from './harness.js';

let t: TestApp;
// A connection of its own, outside the API's pool, to hold wedding rows and watch lock waits.
const side = createDb({ url: testDatabaseUrl(), maxConnections: 2 });
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await side.$disconnect();
  await t.close();
});

let serial = 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function person(prefix: string): Promise<Fixture> {
  serial += 1;
  const f = await couple(t, `${prefix}${serial}@example.test`, wizardInput);
  await buyFull(t, f.weddingId, f.userId);
  return f;
}

/** The largest guest list a wedding may hold, written straight to the database. */
async function fill(f: Fixture, count = 1500): Promise<string[]> {
  const ids = Array.from({ length: count }, (_, i) => `${f.weddingId}-h${i}`);
  await t.db.household.createMany({
    data: ids.map((id) => ({ id, publicId: `${id}-p`, weddingId: f.weddingId, name: id })),
  });
  await t.db.guest.createMany({
    data: ids.map((householdId) => ({
      id: `${householdId}-g`,
      weddingId: f.weddingId,
      householdId,
      firstName: 'Гість',
      lastName: 'Тест',
      position: 0,
    })),
  });
  return ids;
}

interface Timed {
  name: string;
  ms: number;
  status: number;
}

async function timed(name: string, reply: Promise<Reply>): Promise<Timed> {
  const started = performance.now();
  const { status } = await reply;
  return { name, ms: performance.now() - started, status };
}

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** Keeps `inFlight` tag saves of one person going for `ms`, as a script or a stuck tab would. */
async function bulkLoad(f: Fixture, households: string[], inFlight: number, ms: number) {
  const until = performance.now() + ms;
  const statuses: number[] = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: inFlight }, async (_, worker) => {
      // Opened a few at a time: a burst of new sockets overflows the listen queue of the test host.
      await sleep(worker * 10);
      while (performance.now() < until) {
        const tags = i++ % 2 ? { add: ['вип'] } : { remove: ['вип'] };
        const reply = await f.client.post(`${f.base}/guests/bulk`, {
          action: 'tags',
          householdIds: households,
          ...tags,
        });
        statuses.push(reply.status);
      }
    }),
  );
  return statuses;
}

interface Other {
  f: Fixture;
  guest: Guest;
  email: string;
}

async function other(): Promise<Other> {
  const f = await person('other');
  const household = await addHousehold(f, { guests: [{ firstName: 'Гостя', lastName: 'Тест' }] });
  const guest = await openLink(t, await linkOf(f, household.id));
  return { f, guest, email: `other${serial}@example.test` };
}

async function answer(guest: Guest, round: number) {
  const view = await guest.view();
  const status = round % 2 ? 'attending' : 'declined';
  return guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
    householdPublicId: view.householdPublicId,
    householdVersion: view.householdVersion,
    idempotencyKey: `wa-${round}-${guest.publicId}`,
    locale: 'uk',
    guests: view.guests.map((g) => ({
      guestId: g.id,
      responses: view.events.map((e) => ({ eventId: e.id, status })),
    })),
  });
}

/**
 * A guest's page sends its next answer only after the last one came back: an answer carries
 * the household version it read, so one sent meanwhile is rightly refused as stale.
 */
function oneAtATime<T>() {
  let busy = false;
  return (send: () => Promise<T>): Promise<T> | undefined => {
    if (busy) return undefined;
    busy = true;
    return send().finally(() => (busy = false));
  };
}

/** What another person does meanwhile: reads, one save, a guest's answer, sign-in, /health. */
async function probe({ f, guest, email }: Other, ms: number): Promise<Timed[]> {
  const results: Promise<Timed>[] = [];
  const signIn = t.client({ ip: nextIp() });
  const answering = oneAtATime<Timed>();
  let tick = 0;
  const until = performance.now() + ms;
  while (performance.now() < until) {
    tick += 1;
    results.push(
      timed('read', f.client.get(f.base)),
      timed('session', f.client.get('/auth/me')),
      timed('health', f.client.get('/health')),
      timed('save', f.client.patch(`${f.base}/settings`, { city: tick % 2 ? 'Київ' : 'Львів' })),
    );
    const sent = tick % 5 === 0 && answering(() => timed('answer', answer(guest, tick)));
    if (sent) results.push(sent);
    if (tick % 15 === 0) {
      results.push(
        timed('sign-in', signIn.post('/auth/login', { email, password: 'correct-horse-battery' })),
      );
    }
    await sleep(100);
  }
  return Promise.all(results);
}

function expectQuick(results: Timed[]): void {
  const failed = results.filter((r) => r.status >= 300);
  expect(failed).toEqual([]);
  for (const name of ['read', 'session', 'health', 'save', 'answer', 'sign-in']) {
    expect(
      results.some((r) => r.name === name),
      name,
    ).toBe(true);
  }
  // Generous bounds for a busy runner: without the limits others waited several seconds.
  expect(median(results.map((r) => r.ms))).toBeLessThan(500);
  expect(Math.max(...results.map((r) => r.ms))).toBeLessThan(2_000);
}

describe("many parallel bulk saves leave other people's requests quick", () => {
  it('from one person', { timeout: 120_000 }, async () => {
    const someone = await other();
    const a = await person('bulk');
    const households = (await fill(a)).slice(0, 200);
    const [own, others] = await Promise.all([
      bulkLoad(a, households, 40, 5_000),
      probe(someone, 5_000),
    ]);
    expect(own.filter((s) => s !== 200)).toEqual([]);
    expect(own.length).toBeGreaterThan(3);
    expectQuick(others);
  });

  it('from four accounts at once, each in their own wedding', { timeout: 180_000 }, async () => {
    const someone = await other();
    const accounts = [];
    for (let i = 0; i < 4; i++) {
      const f = await person('many');
      accounts.push({ f, households: (await fill(f)).slice(0, 200) });
    }
    const [others, ...own] = await Promise.all([
      probe(someone, 5_000),
      ...accounts.map(({ f, households }) => bulkLoad(f, households, 40, 5_000)),
    ]);
    // Beyond the shared waiting places a bulk save is told to try again, never failed.
    const statuses = own.flat();
    expect(statuses.filter((s) => s !== 200 && s !== 429)).toEqual([]);
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThan(4);
    expectQuick(others);
  });
});

/** Holds the given wedding rows from outside the API until the returned release is called. */
async function hold(weddingIds: string[]): Promise<() => Promise<void>> {
  let release!: () => void;
  let locked!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const ready = new Promise<void>((resolve) => (locked = resolve));
  const done = side.$transaction(
    async (tx) => {
      for (const id of weddingIds) await lockWedding(tx, id);
      locked();
      await released;
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
  await ready;
  return async () => {
    release();
    await done;
  };
}

const lockWaits = async () => {
  const [row] = await side.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return row!.n;
};

async function until(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('Timed out');
    await sleep(20);
  }
}

/** Notes when the reply came, so a test can see what is still waiting. */
function track<T>(reply: Promise<Reply<T>>) {
  const state = { done: false, reply: reply.finally(() => (state.done = true)) };
  return state;
}

/** Accounts whose tag saves over more households than a hand-picked few are bulk writes. */
async function bulkOwners(count: number) {
  const owners = [];
  for (let i = 0; i < count; i++) {
    const f = await person('shared');
    owners.push({ f, households: await fill(f, ORDINARY.rows + 1) });
  }
  return owners;
}

const tagAll = ({ f, households }: { f: Fixture; households: string[] }) =>
  track(
    f.client.post(`${f.base}/guests/bulk`, {
      action: 'tags',
      householdIds: households,
      add: ['a'],
    }),
  );

describe('the shared places of bulk writes', () => {
  it(
    'let an ordinary save of another person start while all are taken',
    { timeout: 60_000 },
    async () => {
      const owners = await bulkOwners(5);
      const someone = await person('ordinary');
      const release = await hold(owners.map((o) => o.f.weddingId));
      const tag = tagAll;
      const bulk: ReturnType<typeof tag>[] = [];
      try {
        bulk.push(...owners.slice(0, 4).map(tag));
        await until(async () => (await lockWaits()) === 4);
        bulk.push(tag(owners[4]!));
        await sleep(300);
        // The fifth bulk save waits in memory, not on a connection.
        expect(await lockWaits()).toBe(4);
        const save = await timed(
          'save',
          someone.client.patch(`${someone.base}/settings`, { city: 'Київ' }),
        );
        expect(save.status).toBe(200);
        expect(bulk.map((b) => b.done)).toEqual([false, false, false, false, false]);
      } finally {
        await release();
      }
      const statuses = (await Promise.all(bulk.map((b) => b.reply))).map((r) => r.status);
      expect(statuses).toEqual([200, 200, 200, 200, 200]);
    },
  );
});

describe('the hall plan saving through its list routes', () => {
  it(
    'is answered at once while every shared place is taken, unless the list is long',
    { timeout: 90_000 },
    async () => {
      const owners = await bulkOwners(4);
      const scene = await createScene(t, { households: [1] });
      const table = await addElement(scene);
      const elements: ElementDto[] = [];
      for (let i = 0; i < ORDINARY.moves + 4; i++) {
        elements.push(await addElement(scene, { x: 100 + i * 10 }));
      }
      const move = (list: ElementDto[]) =>
        scene.client.post(`${scene.base}/floor/elements/bulk`, {
          moves: list.map((e) => ({ id: e.id, revision: e.revision, x: e.x + 5, y: e.y })),
        });
      const release = await hold(owners.map((o) => o.f.weddingId));
      const bulk = owners.map(tagAll);
      let long: ReturnType<typeof track> | undefined;
      try {
        await until(async () => (await lockWaits()) === 4);
        const [guestId] = scene.households[0]!.guests;
        const small = [
          assign(scene, [{ guestId: guestId!, to: seatAt(table, 0) }]),
          move(elements.slice(0, 3)),
          scene.client.post(`${scene.base}/seating/batch`, { ops: 'one' }),
          scene.client.post(`${scene.base}/floor/elements/bulk`, { moves: {} }),
          scene.client.post(`${scene.base}/floor/elements/bulk`, []),
        ].map(track);
        // Answered while the shared places are still held, not after they come free.
        await until(async () => small.every((r) => r.done), 5_000);
        const replies = await Promise.all(small.map((r) => r.reply));
        expect(replies.map((r) => [r.status, errorCode(r)])).toEqual([
          [200, undefined],
          [200, undefined],
          [400, 'validation_failed'],
          [400, 'validation_failed'],
          [400, 'validation_failed'],
        ]);

        // One more than a group of tables.
        long = track(move(elements.slice(3)));
        await sleep(500);
        expect(long.done).toBe(false);
        expect(bulk.map((b) => b.done)).toEqual([false, false, false, false]);
      } finally {
        await release();
      }
      expect((await long!.reply).status).toBe(200);
      expect((await Promise.all(bulk.map((b) => b.reply))).map((r) => r.status)).toEqual([
        200, 200, 200, 200,
      ]);
    },
  );
});

const errorCode = (reply: Reply) => (reply.body as { error?: { code?: string } }).error?.code;

describe('a write sent as multipart to a route that takes no upload', () => {
  it('counts against its person like any other write', { timeout: 60_000 }, async () => {
    const a = await person('multipart');
    const release = await hold([a.weddingId]);
    const sends: Promise<number>[] = [];
    try {
      for (let i = 0; i < 8; i++) {
        sends.push(
          fetch(`${t.url}/api/v1${a.base}/invite-links`, {
            method: 'POST',
            headers: {
              ...headersOf(a.client),
              'content-type': 'multipart/form-data; boundary=x',
            },
            body: 'x',
          }).then((r) => r.status),
        );
      }
      await until(async () => (await lockWaits()) >= 3);
      await sleep(500);
      expect(await lockWaits()).toBe(3);
    } finally {
      await release();
    }
    expect(await Promise.all(sends)).toEqual(Array.from({ length: 8 }, () => 200));
  });
});

describe("one person's waiting write", () => {
  it(
    'never runs once its browser has left, and the next one gets its place',
    { timeout: 60_000 },
    async () => {
      const a = await person('left');
      const release = await hold([a.weddingId]);
      const saves: ReturnType<typeof track>[] = [];
      let next: ReturnType<typeof track> | undefined;
      try {
        for (const city of ['Київ', 'Львів', 'Одеса']) {
          saves.push(track(a.client.patch(`${a.base}/settings`, { city })));
        }
        await until(async () => (await lockWaits()) === 3);
        const leaving = new AbortController();
        const left = fetch(`${t.url}/api/v1${a.base}/households`, {
          method: 'POST',
          signal: leaving.signal,
          headers: headersOf(a.client),
          body: JSON.stringify({ guests: [{ firstName: 'Покинутий', lastName: 'Тест' }] }),
        }).catch((error: Error) => error.name);
        await sleep(200);
        leaving.abort();
        expect(await left).toBe('AbortError');
        next = track(
          a.client.post(`${a.base}/households`, {
            guests: [{ firstName: 'Наступний', lastName: 'Тест' }],
          }),
        );
        await sleep(300);
        expect(await lockWaits()).toBe(3);
      } finally {
        await release();
      }
      expect((await Promise.all(saves.map((s) => s.reply))).map((r) => r.status)).toEqual([
        200, 200, 200,
      ]);
      expect((await next!.reply).status).toBe(201);
      const names = await t.db.guest.findMany({
        where: { weddingId: a.weddingId },
        select: { firstName: true },
      });
      expect(names.map((g) => g.firstName)).toEqual(['Наступний']);
    },
  );
});

function headersOf(client: Client): Record<string, string> {
  return {
    origin: t.config.webOrigin,
    'content-type': 'application/json',
    'x-csrf-token': client.csrf ?? '',
    cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
  };
}

describe('ordinary work is never refused', () => {
  it(
    'a couple saving, the hall plan saving itself and guests answering',
    { timeout: 60_000 },
    async () => {
      const owner = await person('couple');
      serial += 1;
      const partner = t.client({ ip: nextIp() });
      const partnerId = await partner.register(`partner${serial}@example.test`);
      await t.db.weddingMember.create({
        data: { weddingId: owner.weddingId, userId: partnerId, role: 'couple' },
      });
      const guests = [];
      for (let i = 0; i < 5; i++) {
        const household = await addHousehold(owner, {
          guests: [{ firstName: `Гість${i}`, lastName: 'Тест' }],
        });
        guests.push(await openLink(t, await linkOf(owner, household.id)));
      }
      const floor = `${owner.base}/events/${owner.events.banquet}/floor`;
      expect((await owner.client.request('PUT', floor, {})).status).toBe(200);
      let element = (
        await owner.client.post<ElementResultDto>(`${floor}/elements`, {
          type: 'round',
          x: 500,
          y: 500,
        })
      ).body.element;

      const statuses: number[] = [];
      const note = <T>(reply: Promise<Reply<T>>) => reply.then((r) => statuses.push(r.status));
      const saves: Promise<unknown>[] = [];
      const pages = guests.map((guest) => ({ guest, answering: oneAtATime<unknown>() }));
      const until = performance.now() + 3_000;
      const autosave = (async () => {
        for (let x = 0; performance.now() < until; x++) {
          const reply = await ifMatch<ElementResultDto>(
            owner.client,
            'PATCH',
            `${floor}/elements/${element.id}`,
            element.revision,
            { x: 500 + (x % 10) },
          );
          statuses.push(reply.status);
          if (reply.status === 200) element = reply.body.element;
        }
      })();
      for (let tick = 0; performance.now() < until; tick++) {
        saves.push(
          note(owner.client.patch(`${owner.base}/settings`, { city: tick % 2 ? 'Київ' : 'Львів' })),
          note(
            partner.patch(`${owner.base}/settings`, { partner2Name: tick % 2 ? 'Тарас' : 'Остап' }),
          ),
        );
        if (tick % 10 === 0) {
          for (const { guest, answering } of pages) {
            const sent = answering(() => note(answer(guest, tick)));
            if (sent) saves.push(sent);
          }
        }
        await sleep(100);
      }
      await Promise.all([autosave, ...saves]);
      expect(statuses.filter((s) => s !== 200)).toEqual([]);
      expect(statuses.length).toBeGreaterThan(50);
    },
  );

  it('locking sixty hall plan elements at once', { timeout: 60_000 }, async () => {
    const scene = await createScene(t);
    const elements: ElementDto[] = [];
    for (let i = 0; i < 60; i++) elements.push(await addElement(scene, { x: 100 + i * 10 }));
    const replies = await Promise.all(
      elements.map((e) =>
        ifMatch(scene.client, 'PATCH', `${scene.base}/floor/elements/${e.id}`, e.revision, {
          locked: true,
        }),
      ),
    );
    expect(replies.map((r) => r.status)).toEqual(elements.map(() => 200));
  });
});

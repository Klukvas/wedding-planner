/** A diet note that is taken back or removed takes every stored file made with it (D17). */
import { setTimeout as sleep } from 'node:timers/promises';
import { inflateRawSync } from 'node:zlib';
import type { ExportDto, ExportListDto } from '@wp/core/contracts/print';
import { addDays, addMonths, toDbDate, todayIn } from '@wp/core/time';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ExportWorker } from '../../src/modules/print/export.worker.js';
import { DeletionJournal } from '../../src/modules/privacy/journal.js';
import { Replay } from '../../src/modules/privacy/replay.js';
import { Retention } from '../../src/modules/privacy/retention.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import {
  addHousehold,
  couple,
  linkOf,
  ok,
  openLink,
  upload,
  type Fixture,
  type Guest,
} from './fixtures.js';
import { buyFull } from './floor-fixtures.js';
import { startTestApp, type TestApp } from './harness.js';
import { fetchFile, finished } from './print-fixtures.js';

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
let serial = 0;

interface Wedding {
  f: Fixture;
  household: string;
  otherHousehold: string;
  guest: Guest;
  /** The guest with the note, a companion with one too, and somebody without. */
  noted: string;
  companion: string;
  plain: string;
}

async function wedding(): Promise<Wedding> {
  serial += 1;
  const f = await couple(t, `diet${serial}@example.test`);
  await buyFull(t, f.weddingId, f.userId);
  await ok(f.client.request('PUT', `${f.base}/events/${f.events.banquet}/floor`, {}));
  const household = await addHousehold(f, {
    name: 'Шевчуки',
    guests: [{ firstName: 'Марія' }, { firstName: 'Петро' }],
    plusOnesAllowed: 1,
    events: [f.events.banquet],
  });
  const other = await addHousehold(f, {
    name: 'Коваль',
    guests: [{ firstName: 'Ірина' }],
    events: [f.events.banquet],
  });
  const guest = await openLink(t, await linkOf(f, household.id));
  const view = await guest.view();
  await ok(
    guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
      householdPublicId: view.householdPublicId,
      householdVersion: view.householdVersion,
      locale: 'uk',
      idempotencyKey: `diet-${serial}-first`,
      guests: [
        {
          guestId: view.guests[0]!.id,
          responses: [{ eventId: f.events.banquet, status: 'attending' }],
          dietary: { text: NOTE, consent: true },
        },
      ],
      plusOnes: [
        {
          firstName: 'Ліна',
          responses: [{ eventId: f.events.banquet, status: 'attending' }],
          dietary: { text: 'лактоза', consent: true },
        },
      ],
    }),
  );
  const answered = await guest.view();
  return {
    f,
    household: household.id,
    otherHousehold: other.id,
    guest,
    noted: view.guests[0]!.id,
    plain: view.guests[1]!.id,
    companion: answered.guests.at(-1)!.id,
  };
}

const exportsOf = (w: Wedding) => `${w.f.base}/exports`;

async function make(w: Wedding, body: Record<string, unknown>): Promise<ExportDto> {
  const reply = await w.f.client.post<ExportDto>(exportsOf(w), body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(202);
  const done = await finished(w.f.client, w.f.weddingId, reply.body.id);
  expect(done.status, done.errorCode ?? '').toBe('done');
  return done;
}

interface Made {
  sensitive: (ExportDto & { key: string })[];
  clean: ExportDto;
}

const keyOf = async (id: string) =>
  (await t.db.exportJob.findUniqueOrThrow({ where: { id }, include: { file: true } })).file!
    .storageKey;

/** The kitchen summary, its CSV and the restaurant package, and one file without notes. */
async function files(w: Wedding): Promise<Made> {
  const eventId = w.f.events.banquet;
  const sensitive = [];
  for (const kind of ['kitchen_csv', 'kitchen_summary', 'print_package']) {
    const done = await make(w, { kind, eventId, dietary: true, allergyNames: true });
    sensitive.push({ ...done, key: await keyOf(done.id) });
  }
  const clean = await make(w, { kind: 'kitchen_csv', eventId });
  return { sensitive, clean };
}

const list = async (w: Wedding) => (await ok(w.f.client.get<ExportListDto>(exportsOf(w)))).exports;

/**
 * Gone for the page, for the old link, from the storage and from the database's live files. The
 * file without notes stays, unless the removal takes every export anyway.
 */
async function expectRemoved(w: Wedding, made: Made, everything = false): Promise<void> {
  const now = await list(w);
  for (const before of made.sensitive) {
    expect(now.find((e) => e.id === before.id)).toMatchObject({
      expired: true,
      errorCode: 'data_removed',
      downloadUrl: null,
    });
    expect((await fetchFile(t, w.f.client, before.downloadUrl!)).response.status).toBe(404);
    expect(await storage.exists(before.key)).toBe(false);
    expect(
      (await t.db.storedFile.findUnique({ where: { storageKey: before.key } }))?.deletedAt,
    ).not.toBeNull();
  }
  if (everything) return;
  expect(now.find((e) => e.id === made.clean.id)).toMatchObject({
    expired: false,
    errorCode: null,
  });
  const clean = await fetchFile(
    t,
    w.f.client,
    now.find((e) => e.id === made.clean.id)!.downloadUrl!,
  );
  expect(clean.response.status).toBe(200);
}

async function expectKept(w: Wedding, made: Made): Promise<void> {
  const now = await list(w);
  for (const before of made.sensitive) {
    expect(now.find((e) => e.id === before.id)).toMatchObject({ expired: false, errorCode: null });
    expect(await storage.exists(before.key)).toBe(true);
  }
}

/** Names of the entries, through the central directory. */
function entries(bytes: Buffer): Map<string, Buffer> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const found = new Map<string, Buffer>();
  let offset = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i += 1) {
    const size = bytes.readUInt32LE(offset + 20);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const local = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const start = local + 30 + nameLength;
    found.set(name, inflateRawSync(bytes.subarray(start, start + size)));
    offset += 46 + nameLength;
  }
  return found;
}

const dataExport = async (w: Wedding) =>
  entries((await fetchFile(t, w.f.client, `/api/v1${w.f.base}/privacy/export`)).data);

async function guestWithdraws(w: Wedding, guestId = w.noted) {
  const view = await w.guest.view();
  return w.guest.client.post(`/guest/${w.guest.publicId}/dietary/withdraw`, {
    householdPublicId: view.householdPublicId,
    householdVersion: view.householdVersion,
    guestId,
  });
}

const coupleClears = (w: Wedding) =>
  w.f.client.request('DELETE', `${w.f.base}/guests/${w.noted}/dietary`);

async function retention(w: Wedding): Promise<void> {
  // Due to go in two weeks: the notice now, the removal fifteen days later.
  const date = addMonths(addDays(todayIn('UTC', new Date()), 14), -6);
  await t.db.wedding.update({ where: { id: w.f.weddingId }, data: { date: toDbDate(date) } });
  const job = t.app.get(Retention);
  await job.run(new Date());
  await job.run(new Date(Date.now() + 15 * 86_400_000));
}

const eraseGuest = (w: Wedding, guestId = w.noted) =>
  w.f.client.post(`${w.f.base}/privacy/guests/${guestId}/erase`, { confirm: true });

/** Retention and erasure remove the other exports too: they name the guests. */
const TAKES_EVERYTHING = ['the retention job clears it', 'the guest is erased'];

const REMOVALS: [string, (w: Wedding) => Promise<unknown>][] = [
  ['the guest withdraws consent', (w) => ok(guestWithdraws(w))],
  ['the couple removes the note', (w) => ok(coupleClears(w), 204)],
  [
    'the couple removes the guest',
    (w) => ok(w.f.client.request('DELETE', `${w.f.base}/guests/${w.noted}?confirm=true`), 204),
  ],
  [
    'the couple deletes the household',
    (w) =>
      ok(w.f.client.request('DELETE', `${w.f.base}/households/${w.household}?confirm=true`), 204),
  ],
  [
    'a bulk delete takes the guest',
    (w) =>
      ok(
        w.f.client.post(`${w.f.base}/guests/bulk`, {
          action: 'delete',
          guestIds: [w.noted],
          confirm: true,
        }),
      ),
  ],
  [
    'the household takes its companion back',
    async (w) => {
      const view = await w.guest.view();
      await ok(
        w.guest.client.post(`/guest/${w.guest.publicId}/plus-ones/remove`, {
          householdPublicId: view.householdPublicId,
          householdVersion: view.householdVersion,
          guestId: w.companion,
        }),
      );
    },
  ],
  ['the retention job clears it', retention],
  ['the guest is erased', (w) => ok(eraseGuest(w), 204)],
  [
    'the journal is replayed over a restored backup',
    async (w) => {
      await t.db.deletionRequest.create({
        data: {
          kind: 'dietary_withdrawal',
          weddingId: w.f.weddingId,
          guestId: w.noted,
          executeAt: new Date(),
          executedAt: new Date(),
        },
      });
      await t.app.get(DeletionJournal).sync();
      await t.app.get(Replay).run();
    },
  ],
  [
    'the clean-up of deleted households meets a note left behind',
    async (w) => {
      const long = new Date(Date.now() - 40 * 86_400_000);
      await t.db.guest.update({ where: { id: w.noted }, data: { deletedAt: long } });
      await t.app.get(Retention).run(new Date());
    },
  ],
];

describe('every way a diet note can disappear', () => {
  it.each(REMOVALS)(
    'removes the stored files when %s',
    async (name, remove) => {
      const w = await wedding();
      const made = await files(w);
      expect((await dataExport(w)).size).toBeGreaterThan(0);
      await remove(w);
      await expectRemoved(w, made, TAKES_EVERYTHING.includes(name));
      const archive = await dataExport(w);
      const stored = [...archive.keys()].filter((name) => name.startsWith('files/'));
      for (const before of made.sensitive) {
        expect(stored.filter((name) => name.endsWith(`${before.id}.pdf`))).toEqual([]);
        expect(stored.filter((name) => name.endsWith(`${before.id}.csv`))).toEqual([]);
      }
    },
    90_000,
  );

  it('keeps them when nothing disappears: an edit, a split, a merge and an import', async () => {
    const w = await wedding();
    const made = await files(w);
    await ok(
      w.f.client.request('PUT', `${w.f.base}/guests/${w.noted}/dietary`, {
        text: 'арахіс і мед',
        consentAttested: true,
      }),
      204,
    );
    const household = await ok(
      w.f.client.get<{ version: number }>(`${w.f.base}/households/${w.household}`),
    );
    const split = await ok(
      w.f.client.post<{ created: { id: string; version: number } }>(
        `${w.f.base}/households/${w.household}/split`,
        { version: household.version, guestIds: [w.noted] },
      ),
    );
    const other = await ok(
      w.f.client.get<{ version: number }>(`${w.f.base}/households/${w.otherHousehold}`),
    );
    await ok(
      w.f.client.post(`${w.f.base}/households/${w.otherHousehold}/merge`, {
        sourceId: split.created.id,
        version: other.version,
        sourceVersion: split.created.version,
      }),
    );
    const preview = await ok(
      upload<{ importId: string }>(
        t,
        w.f.client,
        `${w.f.base}/guests/import/preview`,
        Buffer.from('firstName,lastName\nМарія,\nПетро,\n', 'utf8'),
      ),
    );
    await ok(
      w.f.client.post(`${w.f.base}/guests/import/commit`, {
        importId: preview.importId,
        skipDuplicates: false,
      }),
    );
    await expectKept(w, made);
  }, 90_000);
});

describe('a storage that refuses the removal', () => {
  it('does not fail the withdrawal, hides the file at once and removes it later', async () => {
    const w = await wedding();
    const made = await files(w);
    const refused = vi.spyOn(storage, 'delete').mockRejectedValue(new Error('storage is down'));
    await ok(guestWithdraws(w));
    const now = await list(w);
    for (const before of made.sensitive) {
      expect(now.find((e) => e.id === before.id)).toMatchObject({
        expired: true,
        errorCode: 'data_removed',
        downloadUrl: null,
      });
      expect((await fetchFile(t, w.f.client, before.downloadUrl!)).response.status).toBe(404);
      expect(await storage.exists(before.key)).toBe(true);
    }
    const names = [...(await dataExport(w)).keys()];
    for (const before of made.sensitive) {
      expect(names.filter((name) => name.includes(`-${before.id}.`))).toEqual([]);
    }
    refused.mockRestore();
    await worker.cleanup(new Date());
    await expectRemoved(w, made);
  }, 90_000);

  it('keeps the mark after retention, so the clean-up scan finishes it', async () => {
    const w = await wedding();
    const made = await files(w);
    const refused = vi.spyOn(storage, 'delete').mockRejectedValue(new Error('storage is down'));
    await retention(w);
    refused.mockRestore();
    await worker.cleanup(new Date());
    await expectRemoved(w, made, true);
  }, 90_000);
});

describe('a file being made while the note goes', () => {
  const eventBody = (w: Wedding) => ({
    kind: 'kitchen_summary',
    eventId: w.f.events.banquet,
    dietary: true,
  });

  /** Runs `between` after the document is rendered and before it is stored. */
  async function during(w: Wedding, between: () => Promise<unknown>) {
    const render = worker.browser.render.bind(worker.browser);
    vi.spyOn(worker.browser, 'render').mockImplementationOnce(async (...args) => {
      const rendered = await render(...args);
      await between();
      return rendered;
    });
    const reply = await ok(w.f.client.post<ExportDto>(exportsOf(w), eventBody(w)), 202);
    return reply.id;
  }

  const storedFor = (w: Wedding, id: string) =>
    storage.exists(`weddings/${w.f.weddingId}/exports/${id}.pdf`);

  const settled = async (id: string) => {
    for (let tries = 0; tries < 600; tries += 1) {
      const job = await t.db.exportJob.findUnique({ where: { id } });
      if (!job || job.status === 'done' || job.status === 'failed') return job;
      await sleep(100);
    }
    throw new Error('The export did not finish');
  };

  it.each([
    ['the guest withdraws', (w: Wedding) => ok(guestWithdraws(w))],
    ['the couple removes the note', (w: Wedding) => ok(coupleClears(w), 204)],
    [
      'the guest is removed',
      (w: Wedding) =>
        ok(w.f.client.request('DELETE', `${w.f.base}/guests/${w.noted}?confirm=true`), 204),
    ],
    ['the retention job runs', retention],
  ])(
    'is not stored when %s',
    async (_name, remove) => {
      const w = await wedding();
      const put = vi.spyOn(storage, 'put');
      const id = await during(w, () => remove(w));
      const job = await settled(id);
      // Retention removes the request together with its record.
      if (job) expect(job).toMatchObject({ status: 'failed', errorCode: 'data_removed' });
      expect(await storedFor(w, id)).toBe(false);
      expect(put.mock.calls.filter(([key]) => String(key).includes(id))).toEqual([]);
      expect(await t.db.storedFile.count({ where: { storageKey: { contains: id } } })).toBe(0);
    },
    60_000,
  );

  it('is dropped with its request when the guest is erased', async () => {
    const w = await wedding();
    const id = await during(w, () => ok(eraseGuest(w), 204));
    expect(await settled(id)).toBeNull();
    await sleep(300);
    expect(await storedFor(w, id)).toBe(false);
    expect(await t.db.storedFile.count({ where: { storageKey: { contains: id } } })).toBe(0);
  }, 60_000);

  it('makes a withdrawal that arrives while it is stored wait, then removes it', async () => {
    const w = await wedding();
    const put = storage.put.bind(storage);
    let withdrawal: Promise<unknown> = Promise.resolve();
    let answeredEarly = false;
    vi.spyOn(storage, 'put').mockImplementation(async (key, ...rest) => {
      if (key.includes('/exports/')) {
        let answered = false;
        withdrawal = ok(guestWithdraws(w)).then(() => (answered = true));
        await sleep(500);
        answeredEarly = answered;
      }
      return put(key, ...rest);
    });
    const reply = await ok(w.f.client.post<ExportDto>(exportsOf(w), eventBody(w)), 202);
    await settled(reply.id);
    await withdrawal;
    expect(answeredEarly).toBe(false);
    expect(await storedFor(w, reply.id)).toBe(false);
    expect(await t.db.exportJob.findUniqueOrThrow({ where: { id: reply.id } })).toMatchObject({
      errorCode: 'data_removed',
    });
  }, 60_000);

  it('is stored when the file holds no notes, and when nothing changed', async () => {
    const w = await wedding();
    const render = worker.browser.render.bind(worker.browser);
    vi.spyOn(worker.browser, 'render').mockImplementationOnce(async (...args) => {
      const rendered = await render(...args);
      await ok(guestWithdraws(w));
      return rendered;
    });
    const clean = await make(w, { kind: 'kitchen_summary', eventId: w.f.events.banquet });
    expect(clean.downloadUrl).not.toBeNull();
    const after = await make(w, eventBody(w));
    expect(after.downloadUrl).not.toBeNull();
  }, 60_000);
});

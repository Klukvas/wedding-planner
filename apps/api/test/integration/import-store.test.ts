/** Previews of a guest list in their own Postgres table: who finds them, how long, how many. */
import { importPreviewResultSchema, importResultSchema } from '@wp/core/contracts/guests';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../src/common/logger.js';
import { dropLegacyPreviews, PREVIEW_LIMITS } from '../../src/modules/guests/import-store.js';
import { Retention } from '../../src/modules/privacy/retention.js';
import { couple, nextIp, ok, upload, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type Client, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'store@example.test');
});
afterAll(() => t.close());
beforeEach(() => t.db.importPreview.deleteMany({}));

const MiB = 1024 * 1024;

interface Target {
  client: Client;
  base: string;
}

const previewText = async (text: string, target: Target = f) =>
  importPreviewResultSchema.parse(
    await ok(target.client.post(`${target.base}/guests/import/preview`, { text })),
  );

const previewFile = async (csv: string, target: Target = f) => {
  const reply = await upload(
    t,
    target.client,
    `${target.base}/guests/import/preview`,
    Buffer.from(csv),
  );
  return importPreviewResultSchema.parse(await ok(Promise.resolve(reply)));
};

const remap = (importId: string, target: Target = f) =>
  target.client.post(`${target.base}/guests/import/preview`, {
    importId,
    mapping: { firstName: 1, lastName: 0 },
  });

const commitReply = (importId: string, target: Target = f, extra: object = {}) =>
  target.client.post(`${target.base}/guests/import/commit`, { importId, ...extra });

const commit = async (importId: string, target: Target = f) =>
  importResultSchema.parse(await ok(commitReply(importId, target)));

const rowOf = (id: string) => t.db.importPreview.findUnique({ where: { id } });

const expire = (where: object = {}) =>
  t.db.$executeRawUnsafe(
    `UPDATE "ImportPreview" SET "expiresAt" = now() - interval '1 second'` +
      (Object.keys(where).length ? ` WHERE "id" = '${(where as { id: string }).id}'` : ''),
  );

/** A helper with the guest list, in the wedding of `f`. */
async function helper(email: string): Promise<Target & { userId: string }> {
  const client = t.client({ ip: nextIp() });
  const userId = await client.register(email);
  await t.db.weddingMember.create({
    data: { weddingId: f.weddingId, userId, role: 'helper', sections: ['guests'] },
  });
  return { client, userId, base: f.base };
}

let weddings = 0;
/** Another couple's wedding where `f` helps with the guest list. */
async function anotherWedding(): Promise<Target> {
  weddings += 1;
  const other = await couple(t, `store-couple-${weddings}@example.test`);
  await t.db.weddingMember.create({
    data: { weddingId: other.weddingId, userId: f.userId, role: 'helper', sections: ['guests'] },
  });
  return { client: f.client, base: other.base };
}

describe('one person', () => {
  it('replaces their own earlier preview of the wedding', async () => {
    const first = await previewText('Ярема Бойко');
    const second = await previewText('Ганна Бойко');
    expect(await rowOf(first.importId)).toBeNull();
    expect(errorCode(await commitReply(first.importId))).toBe('not_found');
    expect(errorCode(await remap(first.importId))).toBe('not_found');
    expect(await t.db.importPreview.count({ where: { userId: f.userId } })).toBe(1);
    expect((await commit(second.importId)).guests).toBe(1);
    expect(await rowOf(second.importId)).toBeNull();
  });

  it('keeps three at most: a fourth wedding pushes out the oldest', async () => {
    const targets = [f, await anotherWedding(), await anotherWedding(), await anotherWedding()];
    const ids: string[] = [];
    for (const target of targets) ids.push((await previewText('Олекса Мельник', target)).importId);
    expect(await rowOf(ids[0]!)).toBeNull();
    expect(errorCode(await commitReply(ids[0]!))).toBe('not_found');
    for (const id of ids.slice(1)) expect(await rowOf(id)).not.toBeNull();
    expect(await t.db.importPreview.count({ where: { userId: f.userId } })).toBe(3);
  });

  it('cannot use a preview through another wedding', async () => {
    const other = await anotherWedding();
    const mine = await previewText('Тарас Коваль');
    expect(errorCode(await commitReply(mine.importId, other))).toBe('not_found');
    expect(errorCode(await remap(mine.importId, other))).toBe('not_found');
    const stranger = await couple(t, 'store-stranger@example.test');
    expect(errorCode(await commitReply(mine.importId, stranger))).toBe('not_found');
    expect(await rowOf(mine.importId)).not.toBeNull();
  });
});

describe('two members of one wedding', () => {
  it('keep their previews apart', async () => {
    const other = await helper('store-helper@example.test');
    const mine = await previewText('Ірина Лис');
    const theirs = await previewText('Марко Лис', other);
    expect(await rowOf(mine.importId)).not.toBeNull();
    expect(errorCode(await commitReply(mine.importId, other))).toBe('not_found');
    expect(errorCode(await remap(mine.importId, other))).toBe('not_found');
    expect((await commit(theirs.importId, other)).guests).toBe(1);
    expect((await commit(mine.importId)).guests).toBe(1);
  });
});

describe('a re-mapping', () => {
  it('extends the time without writing the data again', async () => {
    // Names that do not repeat, so that the packed list is too large to sit in the row.
    const name = () => crypto.randomUUID().slice(0, 13);
    const csv = ['Імʼя;Прізвище', ...Array.from({ length: 400 }, () => `${name()};${name()}`)];
    const shown = await previewFile(csv.join('\n'));
    // Older than now, so that the extension shows.
    await t.db.importPreview.update({
      where: { id: shown.importId },
      data: { expiresAt: new Date(Date.now() + 60_000) },
    });
    const before = await rowOf(shown.importId);
    // The packed list lives out of line; a rewrite would give it a new chunk.
    const [{ toast }] = await t.db.$queryRaw<[{ toast: string }]>`
      SELECT reltoastrelid::regclass::text AS toast FROM pg_class WHERE relname = 'ImportPreview'`;
    const chunks = () =>
      t.db.$queryRawUnsafe<{ chunk_id: number }[]>(`SELECT DISTINCT chunk_id::int FROM ${toast}`);
    const stored = await chunks();
    expect(stored).toHaveLength(1);

    const swapped = importPreviewResultSchema.parse(await ok(remap(shown.importId)));
    expect(swapped.importId).toBe(shown.importId);
    const [, first] = csv[1]!.split(';');
    expect(swapped.households[0]!.guests[0]).toMatchObject({ firstName: first });
    const after = await rowOf(shown.importId);
    expect(after!.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(after!.data).toEqual(before!.data);
    expect(await chunks()).toEqual(stored);
  });
});

describe('a commit', () => {
  it('takes the preview once; a repeat answers repeated', async () => {
    const shown = await previewText('Остап Шевчук');
    expect((await commit(shown.importId)).repeated).toBe(false);
    expect(await rowOf(shown.importId)).toBeNull();
    expect(await commit(shown.importId)).toMatchObject({ repeated: true, guests: 1 });
  });

  it('lets one of two at once win', async () => {
    const shown = await previewText('Леся Шевчук, Петро Шевчук');
    const results = await Promise.all([commit(shown.importId), commit(shown.importId)]);
    expect(results.map((r) => r.repeated).sort()).toEqual([false, true]);
    expect(results.map((r) => r.guests)).toEqual([2, 2]);
    const named = { weddingId: f.weddingId, firstName: { in: ['Леся', 'Петро'] } };
    expect(await t.db.guest.count({ where: named })).toBe(2);
  });

  it('keeps the preview when the import fails, for another try', async () => {
    const shown = await previewText('Дарина Ткач');
    const failed = await commitReply(shown.importId, f, {
      eventIds: ['00000000-0000-4000-8000-000000000000'],
    });
    expect(errorCode(failed)).toBe('not_found');
    expect(await rowOf(shown.importId)).not.toBeNull();
    expect((await commit(shown.importId)).guests).toBe(1);
  });
});

describe('an expired preview', () => {
  it('is never read, and the cron removes it', async () => {
    const shown = await previewFile('Імʼя;Прізвище\nВіра;Гнатюк\n');
    await expire({ id: shown.importId });
    expect(errorCode(await remap(shown.importId))).toBe('not_found');
    expect(errorCode(await commitReply(shown.importId))).toBe('not_found');
    expect(await rowOf(shown.importId)).not.toBeNull();
    await t.app.get(Retention).run(new Date());
    expect(await rowOf(shown.importId)).toBeNull();
  });
});

describe('the store for everyone', () => {
  it('refuses with 503 when full, and takes previews again once others expired', async () => {
    // Members of the wedding whose previews take up the whole budget.
    const count = PREVIEW_LIMITS.totalBytes / MiB;
    const users = Array.from({ length: count }, (_, i) => ({
      id: crypto.randomUUID(),
      email: `filler-${i}@example.test`,
      passwordHash: 'x',
      name: 'Filler',
    }));
    await t.db.user.createMany({ data: users });
    await t.db.$executeRaw`
      INSERT INTO "ImportPreview" ("id", "weddingId", "userId", "data", "size", "expiresAt")
      SELECT gen_random_uuid()::text, ${f.weddingId}, u, convert_to(repeat('x', ${MiB}::int), 'UTF8'),
        ${MiB}::int, now() + interval '10 minutes'
      FROM unnest(${users.map((u) => u.id)}::text[]) AS u`;

    const earlier = await t.db.importPreview.count();
    const refused = await f.client.post(`${f.base}/guests/import/preview`, { text: 'Яна Бондар' });
    expect([refused.status, errorCode(refused)]).toEqual([503, 'unavailable']);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await t.db.importPreview.count()).toBe(earlier);

    await expire();
    expect((await previewText('Яна Бондар')).summary.guests).toBe(1);
    await t.db.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
  });
});

describe('the table', () => {
  it('is UNLOGGED in the migrated database, so backups and replicas never carry previews', async () => {
    const [{ persistence }] = await t.db.$queryRaw<[{ persistence: string }]>`
      SELECT relpersistence::text AS persistence FROM pg_class WHERE relname = 'ImportPreview'`;
    expect(persistence).toBe('u');
  });
});

describe('a commit holding a preview', () => {
  const waitingOnLocks = async () => {
    const [{ n }] = await t.db.$queryRaw<[{ n: number }]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    return n;
  };

  it("saves other people's previews while the same person waits for it", async () => {
    const other = await helper('store-waiting@example.test');
    const held = await previewText('Ольга Савчук');
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    // Stands in for a long commit: it has claimed the row and not finished yet.
    const commit = t.db
      .$transaction(
        async (tx) => {
          await tx.$executeRaw`DELETE FROM "ImportPreview" WHERE "id" = ${held.importId}`;
          locked();
          await released;
          throw new Error('rolled back');
        },
        { timeout: 20_000 },
      )
      .catch(() => undefined);
    await holding;
    const mine = previewText('Олег Савчук');
    for (let i = 0; i < 200 && (await waitingOnLocks()) === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(await waitingOnLocks()).toBeGreaterThan(0);

    const started = Date.now();
    const theirs = await previewText('Марта Савчук', other);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(await rowOf(theirs.importId)).not.toBeNull();

    release();
    await commit;
    expect((await mine).summary.guests).toBe(1);
    expect(await t.db.importPreview.count({ where: { userId: f.userId } })).toBe(1);
  });
});

describe('the sizes', () => {
  it('stores an ordinary list of 150 guests in under 64 KiB', async () => {
    const load = <T>(name: string) =>
      import(/* @vite-ignore */ `../../../../scripts/synthetic/${name}.ts`) as Promise<T>;
    const { guestsCsv } = await load<{ guestsCsv(households: unknown): string }>('csv');
    const { buildHouseholds } = await load<{
      buildHouseholds(random: unknown, prefix: string, total: number): unknown;
    }>('guests');
    const { createRandom } = await load<{ createRandom(seed: number): unknown }>('random');
    const shown = await previewFile(guestsCsv(buildHouseholds(createRandom(42), 'csv', 150)));
    expect(shown.summary.guests).toBe(150);
    expect((await rowOf(shown.importId))!.size).toBeLessThan(64 * 1024);
  });
});

describe('previews left in Redis by older releases', () => {
  it('are removed at start, and nothing else is', async () => {
    const legacy = Array.from(
      { length: 1200 },
      (_, i) => `import:w${i % 7}:${crypto.randomUUID()}`,
    );
    const kept = ['rl:0123456789abcdef:a', 'bull:cron:meta', 'importer', 'session:import:x'];
    const write = t.redis.pipeline();
    for (const key of [...legacy, ...kept]) write.set(key, '{"source":"text"}', 'EX', 600);
    await write.exec();
    const logger = { info: vi.fn(), error: vi.fn() } as unknown as Logger;

    expect(await dropLegacyPreviews(t.redis, logger)).toBe(legacy.length);
    expect(await t.redis.exists(...legacy)).toBe(0);
    expect(await t.redis.exists(...kept)).toBe(kept.length);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('only log when Redis refuses', async () => {
    const broken = { scan: () => Promise.reject(new Error('down')) };
    const logger = { info: vi.fn(), error: vi.fn() } as unknown as Logger;
    expect(await dropLegacyPreviews(broken as never, logger)).toBe(0);
    expect(logger.error).toHaveBeenCalledOnce();
  });
});

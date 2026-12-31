/**
 * Refusals, silence and lost replies must cost nobody a file that is in use, keep nobody
 * waiting and leave nothing behind (infra/stored-files.ts).
 */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { reconcileStorage, sweepStoredFiles } from '../../src/infra/stored-files.js';
import { LOGGER } from '../../src/infra/tokens.js';
import { BudgetService } from '../../src/modules/budget/budget.service.js';
import { ContractsService } from '../../src/modules/budget/contracts.service.js';
import { ExportWorker } from '../../src/modules/print/export.worker.js';
import { DeletionService } from '../../src/modules/privacy/deletion.service.js';
import { DeletionJournal } from '../../src/modules/privacy/journal.js';
import { Replay, StorageUnconfirmed } from '../../src/modules/privacy/replay.js';
import { SiteMedia } from '../../src/modules/site/media.service.js';
import { SiteService } from '../../src/modules/site/site.service.js';
import { BrandService } from '../../src/modules/studios/brand.service.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import { addHousehold, couple, ok, type Fixture } from './fixtures.js';
import { buyFull } from './floor-fixtures.js';
import { startTestApp, type TestApp } from './harness.js';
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
// Every test sees only its own rows and objects.
beforeEach(async () => {
  await t.db.storedFile.deleteMany();
  const { storage: config } = t.config;
  if (config.driver !== 'fs') throw new Error('The tests run on the file storage');
  await rm(config.dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const DAY = 86_400_000;
const later = (ms = 20 * 60_000) => new Date(Date.now() + ms);
const scan = (at = later()) => worker.cleanup(at);
const never = () => new Promise<never>(() => {});
let serial = 0;

async function paidWedding(): Promise<Fixture & { guestId: string }> {
  serial += 1;
  const f = await couple(t, `storage${serial}@example.test`);
  const household = await addHousehold(f, {
    name: 'Шевчуки',
    guests: [{ firstName: 'Марія' }, { firstName: 'Петро' }],
    events: [f.events.banquet],
  });
  await buyFull(t, f.weddingId, f.userId);
  return { ...f, guestId: household.guests[0]!.id };
}

const under = async (prefix: string) =>
  (await objectKeys(t)).filter((key) => key.startsWith(prefix));

const caller = (f: Fixture) =>
  ({
    context: { wedding: { id: f.weddingId } },
    session: { user: { id: f.userId, name: 'Test' } },
  }) as Parameters<ContractsService['replace']>[0];

const PDF = Buffer.from('%PDF-1.7\n%%EOF\n');

async function vendorOf(f: Fixture) {
  const vendor = await t.db.vendor.create({ data: { weddingId: f.weddingId, name: 'Florist' } });
  const service = t.app.get(ContractsService);
  return {
    id: vendor.id,
    replace: () => service.replace(caller(f), vendor.id, { data: PDF, name: 'contract.pdf' }),
    remove: () => service.remove(caller(f), vendor.id),
    download: () => service.download(f.weddingId, vendor.id),
  };
}

const picture = () =>
  sharp({ create: { width: 600, height: 400, channels: 3, background: '#556677' } })
    .jpeg()
    .toBuffer();

/** An export the queue knows nothing about, so that only the test runs it. */
async function job(f: Fixture, sensitive = false): Promise<string> {
  const row = await t.db.exportJob.create({
    data: {
      weddingId: f.weddingId,
      kind: 'kitchen_csv',
      containsSensitive: sensitive,
      requestedByUserId: f.userId,
      params: { locale: 'uk', paper: 'a4', names: true, dietary: sensitive, allergyNames: false },
    },
  });
  return row.id;
}

const run = (id: string, attempt = 1) =>
  worker.run(id, { jobId: id, attempt, signal: new AbortController().signal });

type Transaction = (...args: unknown[]) => Promise<unknown>;

/** The nth transaction from now commits, and its reply never arrives. */
function loseReply(nth: number) {
  const transaction = t.db.$transaction.bind(t.db) as Transaction;
  let calls = 0;
  return vi.spyOn(t.db, '$transaction').mockImplementation((async (...args: unknown[]) => {
    calls += 1;
    const result = await transaction(...args);
    if (calls === nth) throw new Error('reply lost');
    return result;
  }) as never);
}

describe('a commit whose reply is lost', () => {
  it('keeps the new contract', async () => {
    const vendor = await vendorOf(await paidWedding());
    await vendor.replace();
    const spy = loseReply(2);
    await expect(vendor.replace()).rejects.toThrow('reply lost');
    spy.mockRestore();
    expect((await vendor.download()).data).toEqual(PDF);
    await scan();
    expect((await vendor.download()).data).toEqual(PDF);
    expect(await orphans(t)).toEqual([]);
  });

  it('keeps the new logo', async () => {
    const s = await studio(t);
    const user = await t.db.user.findUniqueOrThrow({ where: { id: s.userId } });
    const brand = t.app.get(BrandService);
    const data = await picture();
    await brand.setLogo(s.studioId, user, data);
    const spy = loseReply(1);
    await expect(brand.setLogo(s.studioId, user, data)).rejects.toThrow('reply lost');
    spy.mockRestore();
    await scan();
    const { logoFileId } = await t.db.studio.findUniqueOrThrow({ where: { id: s.studioId } });
    expect((await brand.logo(logoFileId!)).length).toBeGreaterThan(0);
    expect(await under(`studios/${s.studioId}/`)).toHaveLength(1);
  });

  it.each(['site_photo', 'ai_image'] as const)('keeps a live %s', async (purpose) => {
    const f = await paidWedding();
    const media = t.app.get(SiteMedia);
    const data = await picture();
    const spy = loseReply(2);
    await expect(media.store(f.weddingId, purpose, data)).rejects.toThrow('reply lost');
    spy.mockRestore();
    await scan();
    const row = await t.db.storedFile.findFirstOrThrow({ where: { weddingId: f.weddingId } });
    expect(row).toMatchObject({ expiresAt: null, deletedAt: null });
    expect(await storage.exists(row.storageKey)).toBe(true);
  });

  it('keeps the photo the page already shows', async () => {
    const f = await paidWedding();
    const site = t.app.get(SiteService);
    const wedding = await t.db.wedding.findUniqueOrThrow({ where: { id: f.weddingId } });
    const who = {
      context: { wedding },
      session: { user: { id: f.userId, name: 'Test' } },
    } as unknown as Parameters<SiteService['upload']>[0];
    const data = await picture();
    const spy = loseReply(3);
    await expect(site.upload(who, 'gallery', { buffer: data })).rejects.toThrow('reply lost');
    spy.mockRestore();
    await scan();
    const { media } = await t.db.weddingSite.findUniqueOrThrow({
      where: { weddingId: f.weddingId },
    });
    const [shown] = (media as { gallery: { id: string }[] }).gallery;
    const row = await t.db.storedFile.findUniqueOrThrow({ where: { id: shown!.id } });
    expect(await storage.exists(row.storageKey)).toBe(true);
  });

  it.each([1, 2])('keeps the export of attempt %i and calls it done', async (attempt) => {
    const f = await paidWedding();
    const id = await job(f);
    const spy = loseReply(2);
    await run(id, attempt).catch(() => {});
    spy.mockRestore();
    await run(id, 2);
    await scan();
    const row = await t.db.exportJob.findUniqueOrThrow({ where: { id }, include: { file: true } });
    expect(row).toMatchObject({ status: 'done', errorCode: null, file: { deletedAt: null } });
    expect(await storage.exists(row.file!.storageKey)).toBe(true);
  });
});

describe('a removal racing what it removes', () => {
  /** Runs `other` to its end just before the next transaction begins. */
  function before(other: () => Promise<unknown>) {
    const transaction = t.db.$transaction.bind(t.db) as Transaction;
    const spy = vi.spyOn(t.db, '$transaction').mockImplementationOnce((async (
      ...args: unknown[]
    ) => {
      spy.mockRestore();
      await other();
      return transaction(...args);
    }) as never);
  }

  it('leaves no contract that no vendor names', async () => {
    const f = await paidWedding();
    const vendor = await vendorOf(f);
    await vendor.replace();
    before(vendor.replace);
    await vendor.remove();
    await scan();
    const row = await t.db.vendor.findUniqueOrThrow({ where: { id: vendor.id } });
    const objects = await under(`weddings/${f.weddingId}/contracts/`);
    expect(objects).toHaveLength(row.contractFileId ? 1 : 0);
  });

  it('leaves no export that no job names', async () => {
    const f = await paidWedding();
    const id = await job(f);
    const transaction = t.db.$transaction.bind(t.db) as Transaction;
    const find = t.db.exportJob.findFirst.bind(t.db.exportJob) as Transaction;
    let ran = false;
    vi.spyOn(t.db.exportJob, 'findFirst').mockImplementationOnce((async (...args: unknown[]) => {
      const found = await find(...args);
      // Recorded between the look at the job and its removal.
      vi.spyOn(t.db, '$transaction').mockImplementation(transaction as never);
      await run(id);
      ran = true;
      return found;
    }) as never);
    await ok(f.client.request('DELETE', `${f.base}/exports/${id}`), 204);
    expect(ran).toBe(true);
    await scan();
    expect(await under(`weddings/${f.weddingId}/exports/`)).toEqual([]);
    expect(await orphans(t)).toEqual([]);
  });
});

describe('a storage that refuses or says nothing', () => {
  async function quickly(work: Promise<unknown>): Promise<void> {
    const started = Date.now();
    await work;
    expect(Date.now() - started).toBeLessThan(5_000);
  }

  async function exported(f: Fixture) {
    const id = await job(f);
    await run(id);
    return id;
  }

  it.each([
    ['says nothing', () => never()],
    ['refuses', () => Promise.reject(new Error('down'))],
  ])(
    'does not hold up the deletion of an export when it %s',
    async (_name, answer) => {
      const f = await paidWedding();
      const id = await exported(f);
      vi.spyOn(storage, 'delete').mockImplementation(answer);
      await quickly(ok(f.client.request('DELETE', `${f.base}/exports/${id}`), 204));
      expect(await t.db.exportJob.count({ where: { id } })).toBe(0);
      vi.restoreAllMocks();
      await scan();
      expect(await under(`weddings/${f.weddingId}/exports/`)).toEqual([]);
    },
    20_000,
  );

  it('does not hold up an erasure', async () => {
    const f = await paidWedding();
    await exported(f);
    vi.spyOn(storage, 'delete').mockImplementation(never);
    vi.spyOn(storage, 'deletePrefix').mockImplementation(never);
    await quickly(
      ok(f.client.post(`${f.base}/privacy/guests/${f.guestId}/erase`, { confirm: true }), 204),
    );
    vi.restoreAllMocks();
    await scan();
    expect(await under(`weddings/${f.weddingId}/exports/`)).toEqual([]);
  }, 20_000);

  type Vendor = Awaited<ReturnType<typeof vendorOf>>;

  it.each<[string, (f: Fixture, vendor: Vendor) => Promise<unknown>, number]>([
    ['removing a contract', (_f, vendor) => vendor.remove(), 0],
    ['replacing a contract', (_f, vendor) => vendor.replace(), 1],
    ['removing its vendor', (f, v) => t.app.get(BudgetService).removeVendor(caller(f), v.id), 0],
  ])(
    'does not hold up %s',
    async (_name, act, left) => {
      const f = await paidWedding();
      const vendor = await vendorOf(f);
      await vendor.replace();
      vi.spyOn(storage, 'delete').mockImplementation(never);
      const started = Date.now();
      await act(f, vendor);
      // The two seconds a removal is waited for, and the database work around them.
      expect(Date.now() - started).toBeLessThan(5_000);
      vi.restoreAllMocks();
      await scan();
      expect(await under(`weddings/${f.weddingId}/contracts/`)).toHaveLength(left);
      expect(await orphans(t)).toEqual([]);
    },
    30_000,
  );

  it('does not stop the other scheduled work', async () => {
    const f = await paidWedding();
    const vendor = await vendorOf(f);
    await vendor.replace();
    await t.db.storedFile.updateMany({ data: { expiresAt: new Date() } });
    vi.spyOn(storage, 'delete').mockImplementation(never);
    const result = await t.app.get(CronRegistry).runAll(later(), undefined, 500);
    expect(result.failed).toContain('export-cleanup');
    expect(result.ran).toContain('privacy-journal');
  }, 20_000);

  const refusedRows = (weddingId: string, data: object) =>
    t.db.storedFile.createMany({
      data: Array.from({ length: 500 }, (_, i) => ({
        weddingId,
        purpose: 'vendor_contract' as const,
        storageKey: `weddings/${weddingId}/refused/${i}-${randomUUID()}`,
        mimeType: 'application/pdf',
        sizeBytes: 1,
        createdAt: new Date(Date.now() - 10 * DAY),
        expiresAt: new Date(Date.now() - 9 * DAY),
        ...data,
      })),
    });

  const refuse = () => {
    const one = storage.delete.bind(storage);
    const all = storage.deletePrefix.bind(storage);
    vi.spyOn(storage, 'delete').mockImplementation(async (key) => {
      if (key.includes('/refused/')) throw new Error('refused');
      await one(key);
    });
    vi.spyOn(storage, 'deletePrefix').mockImplementation(async (prefix) => {
      if (prefix.includes('/refused')) throw new Error('refused');
      await all(prefix);
    });
  };

  it('gives the other expired files their turn after 500 refused ones', async () => {
    const f = await paidWedding();
    const vendor = await vendorOf(f);
    await vendor.replace();
    await refusedRows(f.weddingId, {});
    await t.db.storedFile.updateMany({
      where: { NOT: { storageKey: { contains: '/refused/' } } },
      data: { expiresAt: new Date(Date.now() - DAY) },
    });
    refuse();
    const sweep = () => sweepStoredFiles(t.db, storage, t.app.get(LOGGER), later());
    await sweep();
    await sweep();
    expect(await under(`weddings/${f.weddingId}/contracts/`)).toEqual([]);
  }, 60_000);

  it('gives the other removed photos their turn after 500 refused ones', async () => {
    const f = await paidWedding();
    const media = t.app.get(SiteMedia);
    await t.db.storedFile.createMany({
      data: Array.from({ length: 501 }, () => {
        const id = randomUUID();
        return {
          id,
          weddingId: f.weddingId,
          purpose: 'site_photo' as const,
          storageKey: `weddings/${f.weddingId}/site/${id}/600.webp`,
          mimeType: 'image/webp',
          sizeBytes: 1,
          deletedAt: new Date(Date.now() - 2 * DAY),
        };
      }),
    });
    // Whichever 500 a run reaches first are refused for good; one is left over.
    const refused = new Set<string>();
    const remove = media.remove.bind(media);
    vi.spyOn(media, 'remove').mockImplementation(async (file) => {
      if (refused.size < 500) refused.add(file.id);
      if (refused.has(file.id)) throw new Error('refused');
      await remove(file);
    });
    const cron = t.app.get(CronRegistry);
    await cron.runAll();
    await cron.runAll();
    expect(await t.db.storedFile.count({ where: { weddingId: f.weddingId } })).toBe(500);
  }, 60_000);

  it('is asked about a deleted wedding until it confirms, however long that takes', async () => {
    const f = await paidWedding();
    await t.app.get(SiteMedia).store(f.weddingId, 'site_photo', await picture());
    await ok(
      f.client.post(`${f.base}/privacy/deletion`, { password: 'correct-horse-battery' }),
      201,
    );
    vi.spyOn(storage, 'delete').mockRejectedValue(new Error('down'));
    vi.spyOn(storage, 'deletePrefix').mockRejectedValue(new Error('down'));
    const deletions = t.app.get(DeletionService);
    await deletions.executeDue(later(31 * DAY));
    await deletions.executeDue(later(35 * DAY));
    await scan(later(35 * DAY));
    vi.restoreAllMocks();
    expect(await under(`weddings/${f.weddingId}/`)).not.toEqual([]);
    await scan(later(36 * DAY));
    expect(await under(`weddings/${f.weddingId}/`)).toEqual([]);
  }, 30_000);
});

describe('after a restore', () => {
  it('removes exports the database does not name, and only reports other strays', async () => {
    const f = await paidWedding();
    const id = await job(f);
    await run(id);
    const stray = (path: string) => `weddings/${f.weddingId}/${path}`;
    for (const path of ['exports/later.csv', 'exports/later.csv.1.tmp', 'site/x/600.webp']) {
      await storage.put(stray(path), PDF, 'application/pdf');
    }
    await storage.put('journal/deletions.jsonl', Buffer.from(''), 'text/plain');
    await t.app.get(SiteMedia).store(f.weddingId, 'site_photo', await picture());

    const result = await reconcileStorage(t.db, storage, t.app.get(LOGGER));

    expect(result).toEqual({ removed: 2, failed: 0, unnamed: [stray('site/x/600.webp')] });
    expect(await under(stray('exports/'))).toHaveLength(1);
    expect(await under(stray('site/x/'))).toHaveLength(1);
    expect(await storage.exists('journal/deletions.jsonl')).toBe(true);
    // The application never stores an empty journal, and later reads refuse one.
    await storage.delete('journal/deletions.jsonl');
  });

  it.each(['delete', 'putIfVersion'] as const)(
    'finishes the database before saying that the storage refused to %s',
    async (refused) => {
      const f = await paidWedding();
      await t.db.dietaryNote.create({
        data: {
          weddingId: f.weddingId,
          guestId: f.guestId,
          text: 'арахіс',
          consentAt: new Date(Date.now() - DAY),
          consentVersion: '1',
          consentSource: 'couple',
        },
      });
      await run(await job(f, true));
      // Withdrawn after the backup: only the journal knows.
      const entry = await t.db.deletionRequest.create({
        data: {
          kind: 'dietary_withdrawal',
          weddingId: f.weddingId,
          guestId: f.guestId,
          executeAt: new Date(),
          executedAt: new Date(),
        },
      });
      await t.app.get(DeletionJournal).sync();
      await t.db.deletionRequest.delete({ where: { id: entry.id } });
      // A request made since, which the journal does not have yet.
      if (refused === 'putIfVersion') {
        await t.db.deletionRequest.create({
          data: { kind: 'wedding', weddingId: f.weddingId, executeAt: later(DAY) },
        });
      }
      vi.spyOn(storage, refused).mockRejectedValue(new Error('refused'));

      await expect(t.app.get(Replay).run()).rejects.toThrow(StorageUnconfirmed);

      expect(
        await t.db.dietaryNote.findUniqueOrThrow({ where: { guestId: f.guestId } }),
      ).toMatchObject({ text: null });
      expect(await t.db.deletionRequest.count({ where: { id: entry.id } })).toBe(1);
    },
  );

  it('says what it could not remove', async () => {
    const f = await paidWedding();
    await storage.put(`weddings/${f.weddingId}/exports/later.csv`, PDF, 'text/csv');
    vi.spyOn(storage, 'delete').mockRejectedValue(new Error('down'));
    const result = await reconcileStorage(t.db, storage, t.app.get(LOGGER));
    expect(result).toMatchObject({ removed: 0, failed: 1 });
  });
});

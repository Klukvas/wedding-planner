import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ExportDto, ExportListDto } from '@wp/core/contracts/print';
import { planLayout } from '@wp/core/print';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ExportWorker } from '../../src/modules/print/export.worker.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import { PdfBrowser } from '../../src/print/browser.js';
import { ok } from './fixtures.js';
import { createScene } from './floor-fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';
import { pdfFacts, strokedBoxes } from './pdf-reader.js';
import {
  EXPORT_POLL_MS,
  exported,
  fetchFile,
  seatedScene,
  type SeatedScene,
} from './print-fixtures.js';
import { join, person, weddingTeam } from './studio-fixtures.js';

let t: TestApp;
let scene: SeatedScene;
let worker: ExportWorker;

beforeAll(async () => {
  t = await startTestApp();
  worker = t.app.get(ExportWorker);
  scene = await seatedScene(t, 150);
  await t.db.user.update({ where: { id: scene.userId }, data: { emailVerifiedAt: new Date() } });
  await t.db.dietaryNote.create({
    data: {
      weddingId: scene.weddingId,
      guestId: scene.guests[0]!,
      text: 'Алергія на горіхи',
      consentAt: new Date(),
      consentVersion: '1',
      consentSource: 'couple',
    },
  });
  await t.db.menuOption.create({
    data: { weddingId: scene.weddingId, eventId: scene.eventId, label: { uk: '=Судак' } },
  });
}, 60_000);
afterAll(() => t.close());

const url = () => `/weddings/${scene.weddingId}/exports`;
const download = async (dto: ExportDto, client = scene.client) => {
  const file = await fetchFile(t, client, dto.downloadUrl!);
  expect(file.response.status).toBe(200);
  return file;
};

describe('documents', () => {
  it('prints the package for 150 guests within 30 seconds, with every glyph embedded', async () => {
    const started = performance.now();
    const done = await exported(scene, {
      kind: 'print_package',
      eventId: scene.eventId,
      names: true,
      dietary: true,
    });
    const elapsed = performance.now() - started;
    process.stdout.write(`print_package, 150 guests: ${Math.round(elapsed)} ms\n`);
    expect(done).toMatchObject({ status: 'done', progress: 100, containsSensitive: true });
    expect(elapsed).toBeLessThan(30_000);

    const { response, data } = await download(done);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="print-package-.*-sensitive-delete-after-\d{4}-\d{2}-\d{2}\.pdf"$/,
    );
    const facts = pdfFacts(data);
    // Plan, names by table, 3 list pages, 5 sheets of table cards, 25 of place cards, kitchen.
    expect(facts.pages.length).toBeGreaterThanOrEqual(35);
    expect(facts.pages.length).toBeLessThanOrEqual(40);
    expect(facts.fonts.length).toBeGreaterThan(2);
    expect(facts.fonts.filter((f) => !f.embedded)).toEqual([]);

    // Health data is kept for a day at most.
    const lifetime = new Date(done.expiresAt!).getTime() - new Date(done.finishedAt!).getTime();
    expect(lifetime).toBe(24 * 3_600_000);
    // The hall as it was is kept with the export.
    expect(await t.db.floorPlanVersion.count({ where: { weddingId: scene.weddingId } })).toBe(1);
  }, 90_000);

  it.each([
    ['a3', 2000, 1500, 100],
    ['a4', 2000, 1500, 100],
    ['a4', 4000, 2600, 200],
  ] as const)(
    'draws the hall to scale on %s (%i × %i cm)',
    async (paper, widthCm, heightCm, atMost) => {
      const hall = await createScene(t, { hall: { widthCm, heightCm } });
      const done = await exported(hall, { kind: 'floor_plan', eventId: hall.eventId, paper });
      expect(done.status).toBe('done');
      const { data } = await fetchFile(t, hall.client, done.downloadUrl!);
      const layout = planLayout({ x: -4, y: -4, width: widthCm + 8, height: heightCm + 8 }, paper);
      expect(layout.scale).toBeGreaterThanOrEqual(atMost === 200 ? 200 : 50);
      expect(pdfFacts(data).pages).toHaveLength(layout.tiles.length);
      const expected = {
        width: (widthCm * 10) / layout.scale,
        height: (heightCm * 10) / layout.scale,
      };
      const wall = strokedBoxes(data).sort(
        (a, b) => b.widthMm * b.heightMm - a.widthMm * a.heightMm,
      )[0]!;
      expect(Math.abs(wall.widthMm - expected.width)).toBeLessThan(0.5);
      expect(Math.abs(wall.heightMm - expected.height)).toBeLessThan(0.5);
    },
    EXPORT_POLL_MS + 30_000,
  );

  it(
    'spreads a hall that does not fit even at 1:200 over several sheets',
    async () => {
      const hall = await createScene(t, { hall: { widthCm: 9000, heightCm: 6000 } });
      const done = await exported(hall, { kind: 'floor_plan', eventId: hall.eventId, paper: 'a4' });
      const { data } = await fetchFile(t, hall.client, done.downloadUrl!);
      expect(pdfFacts(data).pages.length).toBeGreaterThan(1);
    },
    EXPORT_POLL_MS + 30_000,
  );

  it.each(['floor_plan', 'seating_list', 'table_cards', 'place_cards', 'kitchen_summary'])(
    'prints %s on its own in Polish',
    async (kind) => {
      const done = await exported(scene, { kind, eventId: scene.eventId, locale: 'pl' });
      expect(done).toMatchObject({ status: 'done', locale: 'pl', containsSensitive: false });
      expect(done.fileName).toMatch(/^[a-z-]+-\d{4}-\d{2}-\d{2}\.pdf$/);
    },
    EXPORT_POLL_MS + 30_000,
  );

  it('writes the kitchen CSV, with formulas disarmed and allergies only when asked', async () => {
    await t.db.eventResponse.create({
      data: {
        weddingId: scene.weddingId,
        eventId: scene.eventId,
        guestId: scene.guests[0]!,
        status: 'attending',
        source: 'user',
        menuOptionId: (await t.db.menuOption.findFirstOrThrow()).id,
      },
    });
    const plain = await exported(scene, { kind: 'kitchen_csv' });
    const text = (await download(plain)).data.toString('utf8');
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text).toContain("'=Судак");
    expect(text).not.toContain('горіхи');

    const full = await exported(scene, { kind: 'kitchen_csv', dietary: true, allergyNames: true });
    expect((await download(full)).data.toString('utf8')).toMatch(/горіхи.*Олександра-Вікторія/);
  }, 30_000);

  it('says so when there is nothing to print', async () => {
    const empty = await createScene(t);
    const done = await exported(empty, { kind: 'place_cards', eventId: empty.eventId });
    expect(done).toMatchObject({ status: 'failed', errorCode: 'nothing_to_print' });
    expect(done.downloadUrl).toBeNull();
  }, 30_000);

  it('asks for a floor plan before printing a hall', async () => {
    const event = await t.db.event.create({
      data: {
        weddingId: scene.weddingId,
        kind: 'ceremony',
        date: new Date('2030-06-15'),
        startTime: '12:00',
      },
    });
    const reply = await scene.client.post(url(), { kind: 'floor_plan', eventId: event.id });
    expect([reply.status, errorCode(reply)]).toEqual([409, 'conflict']);
    await t.db.event.delete({ where: { id: event.id } });
  });
});

describe('access and lifetime', () => {
  let plain: ExportDto;
  let sensitive: ExportDto;

  beforeAll(async () => {
    plain = await exported(scene, { kind: 'seating_list', eventId: scene.eventId });
    sensitive = await exported(scene, { kind: 'kitchen_csv', dietary: true });
  }, 60_000);

  it('gives a helper the files of their sections only', async () => {
    const couple = { client: scene.client, userId: scene.userId, email: '' };
    const helper = await person(t, 'print-helper');
    await join(t, couple, weddingTeam(scene.weddingId), helper, {
      kind: 'helper',
      sections: ['print'],
    });
    const list = await helper.client.get<ExportListDto>(url());
    const byId = new Map(list.body.exports.map((e) => [e.id, e]));
    expect(byId.get(sensitive.id)!.downloadUrl).toBeNull();
    await download(byId.get(plain.id)!, helper.client);

    const dietary = await helper.client.post(url(), { kind: 'kitchen_csv', dietary: true });
    expect([dietary.status, errorCode(dietary)]).toEqual([403, 'forbidden']);
    // A link is made for one person; passing it on does not carry their rights.
    const passedOn = await fetchFile(t, helper.client, sensitive.downloadUrl!);
    expect(passedOn.response.status).toBe(410);
    expect((await helper.client.request('DELETE', `${url()}/${plain.id}`)).status).toBe(204);

    const guests = await person(t, 'guests-helper');
    await join(t, couple, weddingTeam(scene.weddingId), guests, {
      kind: 'helper',
      sections: ['guests'],
    });
    expect((await guests.client.get(url())).status).toBe(403);
  }, 60_000);

  it('refuses strangers, visitors and altered links', async () => {
    const stranger = await person(t, 'stranger');
    expect((await stranger.client.get(url())).status).toBe(404);
    expect((await t.client().get(url())).status).toBe(401);
    const altered = sensitive.downloadUrl!.replace(/signature=.{4}/, 'signature=AAAA');
    expect((await fetchFile(t, scene.client, altered)).response.status).toBe(410);
    const longer = sensitive.downloadUrl!.replace(/expires=\d+/, `expires=${Date.now() * 2}`);
    expect((await fetchFile(t, scene.client, longer)).response.status).toBe(410);
  });

  it('removes files when their time is up', async () => {
    const row = await t.db.exportJob.findUniqueOrThrow({
      where: { id: sensitive.id },
      include: { file: true },
    });
    await worker.cleanup(new Date(Date.now() + 25 * 3_600_000));
    const file = await t.db.storedFile.findUniqueOrThrow({ where: { id: row.fileId! } });
    expect(file.deletedAt).not.toBeNull();
    expect((await fetchFile(t, scene.client, sensitive.downloadUrl!)).response.status).toBe(404);
  });

  it('removes the other expired files when the storage refuses one', async () => {
    const files = [
      await exported(scene, { kind: 'kitchen_csv', dietary: true }),
      await exported(scene, { kind: 'kitchen_csv', dietary: true }),
    ];
    const rows = await t.db.exportJob.findMany({
      where: { id: { in: files.map((f) => f.id) } },
      include: { file: true },
    });
    const stuck = rows[0]!.file!;
    const storage = t.app.get<StorageProvider>(STORAGE);
    const remove = storage.delete.bind(storage);
    const spy = vi.spyOn(storage, 'delete').mockImplementation(async (key) => {
      if (key === stuck.storageKey) throw new Error('refused');
      await remove(key);
    });
    const later = new Date(Date.now() + 25 * 3_600_000);
    const deleted = async (id: string) =>
      (await t.db.storedFile.findUniqueOrThrow({ where: { id } })).deletedAt !== null;
    await worker.cleanup(later);
    expect([await deleted(stuck.id), await deleted(rows[1]!.file!.id)]).toEqual([false, true]);
    spy.mockRestore();
    await worker.cleanup(later);
    expect(await deleted(stuck.id)).toBe(true);
  }, 30_000);

  it('marks a file as outdated once the data it was made from has changed', async () => {
    const list = async () => (await scene.client.get<ExportListDto>(url())).body.exports;
    const made = await exported(scene, { kind: 'seating_list', eventId: scene.eventId });
    expect(made.outdated).toBe(false);
    // Asking for another document changes nothing in this one.
    await exported(scene, { kind: 'kitchen_csv' });
    expect((await list()).find((e) => e.id === made.id)!.outdated).toBe(false);

    const { household } = await t.db.guest.findUniqueOrThrow({
      where: { id: scene.guests[1]! },
      select: { household: { select: { version: true } } },
    });
    const renamed = await scene.client.patch(
      `/weddings/${scene.weddingId}/guests/${scene.guests[1]}`,
      { householdVersion: household.version, firstName: 'Ярина' },
    );
    expect(renamed.status, JSON.stringify(renamed.body)).toBeLessThan(300);
    expect((await list()).find((e) => e.id === made.id)!.outdated).toBe(true);
    const single = await scene.client.get<ExportDto>(`${url()}/${made.id}`);
    expect(single.body.outdated).toBe(true);
    const fresh = await exported(scene, { kind: 'seating_list', eventId: scene.eventId });
    expect(fresh.outdated).toBe(false);
  }, 60_000);

  it('marks a kitchen list as outdated once a consent is withdrawn', async () => {
    const guestId = scene.guests[0]!;
    await ok(
      scene.client.request('PUT', `/weddings/${scene.weddingId}/guests/${guestId}/dietary`, {
        text: 'без горіхів',
        consentAttested: true,
      }),
      204,
    );
    const made = await exported(scene, { kind: 'kitchen_csv', dietary: true });
    expect(made.outdated).toBe(false);
    await ok(
      scene.client.request('DELETE', `/weddings/${scene.weddingId}/guests/${guestId}/dietary`),
      204,
    );
    const single = await scene.client.get<ExportDto>(`${url()}/${made.id}`);
    expect(single.body.outdated).toBe(true);
    const [latest] = await t.db.responseRevision.findMany({
      where: { weddingId: scene.weddingId },
      orderBy: { seq: 'desc' },
      take: 1,
    });
    expect(latest!.changes).toEqual([expect.objectContaining({ to: 'withdrawn' })]);
  }, 60_000);

  it('says that a plan is too large to draw, instead of failing half way', async () => {
    const hall = await createScene(t, { hall: { widthCm: 20_000, heightCm: 20_000 } });
    const plan = await t.db.floorPlan.findUniqueOrThrow({ where: { eventId: hall.eventId } });
    await t.db.floorElement.createMany({
      data: Array.from({ length: 500 }, (_, i) => ({
        id: `${hall.eventId}-t${i}`,
        weddingId: hall.weddingId,
        planId: plan.id,
        type: 'round' as const,
        x: 400 + (i % 25) * 750,
        y: 400 + Math.floor(i / 25) * 900,
        w: 150,
        h: 150,
        seatCount: 100,
        tableLabel: String(i + 1),
      })),
    });
    const done = await exported(hall, { kind: 'floor_plan', eventId: hall.eventId, paper: 'a4' });
    expect(done).toMatchObject({ status: 'failed', errorCode: 'plan_too_large' });
    // Documents that do not draw the chairs still work.
    const cards = await exported(hall, { kind: 'table_cards', eventId: hall.eventId });
    expect(cards.status).toBe('done');
  }, 60_000);

  it('makes one export of a double submit, and says what each was made with', async () => {
    const body = { kind: 'floor_plan', eventId: scene.eventId, paper: 'a4', names: true };
    const count = () => t.db.exportJob.count({ where: { weddingId: scene.weddingId } });
    const before = await count();
    const replies = await Promise.all([
      scene.client.post<ExportDto>(url(), body),
      scene.client.post<ExportDto>(url(), body),
    ]);
    expect(replies.map((r) => r.status)).toEqual([202, 202]);
    expect(replies[1]!.body.id).toBe(replies[0]!.body.id);
    expect(await count()).toBe(before + 1);
    expect(replies[0]!.body).toMatchObject({
      paper: 'a4',
      names: true,
      locale: 'uk',
      containsSensitive: false,
      allergyNames: false,
    });
    // Other options are another document.
    const other = await scene.client.post<ExportDto>(url(), { ...body, paper: 'a3' });
    expect(other.body.id).not.toBe(replies[0]!.body.id);
    for (const made of [replies[0]!.body, other.body]) {
      await vi.waitFor(
        async () => {
          const now = await scene.client.get<ExportDto>(`${url()}/${made.id}`);
          expect(now.body.status).toBe('done');
        },
        { timeout: 30_000, interval: 200 },
      );
    }
    // A finished one does not stand in for a new request.
    const again = await scene.client.post<ExportDto>(url(), body);
    expect(again.body.id).not.toBe(replies[0]!.body.id);
  }, 60_000);

  it('holds back a fourth export while three are waiting', async () => {
    await t.db.exportJob.createMany({
      data: [0, 1, 2].map(() => ({
        weddingId: scene.weddingId,
        kind: 'seating_list' as const,
        params: { locale: 'uk', progress: 0 },
      })),
    });
    const reply = await scene.client.post(url(), {
      kind: 'seating_list',
      eventId: scene.eventId,
    });
    expect([reply.status, errorCode(reply)]).toEqual([429, 'rate_limited']);
    // Jobs that no worker will ever finish are closed after a while.
    await worker.cleanup(new Date(Date.now() + 3_600_000));
    expect(await t.db.exportJob.count({ where: { status: 'queued' } })).toBe(0);
  });

  it('tells the print page where the finder is, while it is on', async () => {
    const slug = async () => (await scene.client.get<ExportListDto>(url())).body.finderSlug;
    const where = { id: scene.weddingId };
    const wedding = await t.db.wedding.findUniqueOrThrow({ where });
    await t.db.wedding.update({ where, data: { finderEnabled: true } });
    expect(await slug()).toBe(wedding.finderSlug);
    await t.db.wedding.update({ where, data: { finderEnabled: false } });
    expect(await slug()).toBeNull();
    await t.db.wedding.update({ where, data: { finderEnabled: wedding.finderEnabled } });
  });

  it('keeps PDF for the full plan, and the kitchen table free', async () => {
    const free = await createScene(t, { full: false, households: [2] });
    const list = await free.client.get<ExportListDto>(`/weddings/${free.weddingId}/exports`);
    expect(list.body.pdfIncluded).toBe(false);
    const pdf = await free.client.post(`/weddings/${free.weddingId}/exports`, {
      kind: 'floor_plan',
      eventId: free.eventId,
    });
    expect([pdf.status, errorCode(pdf)]).toEqual([403, 'feature_unavailable']);
    expect((await exported(free, { kind: 'kitchen_csv' })).status).toBe('done');
  }, 30_000);

  it(
    'starts a new browser after the old one died',
    async () => {
      const inside = worker.browser as unknown as {
        instance(): Promise<{ close(): Promise<void> }>;
      };
      await (await inside.instance()).close();
      const done = await exported(scene, { kind: 'seating_list', eventId: scene.eventId });
      expect(done.status).toBe('done');
    },
    EXPORT_POLL_MS + 30_000,
  );
});

describe('the renderer', () => {
  it('reaches no network and gives up when told to', async () => {
    let hits = 0;
    const server = createServer((_request, response) => {
      hits += 1;
      response.end('x');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const browser = new PdfBrowser();
    try {
      const { pdf } = await browser.render(
        `<html><head><link rel="stylesheet" href="${origin}/a.css"></head><body>
         <img src="${origin}/b.png"><iframe src="${origin}/c"></iframe>
         <script>fetch('${origin}/d')</script>text</body></html>`,
      );
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
      expect(hits).toBe(0);
      await expect(browser.render('<p>late</p>', AbortSignal.abort())).rejects.toThrow();
    } finally {
      await browser.close();
      server.close();
    }
  }, 30_000);
});

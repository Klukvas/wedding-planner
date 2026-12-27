/** Cut corners and annexes of a hall: stored as entered, kept by every path that copies a hall. */
import type {
  FloorPayloadDto,
  PlanResultDto,
  RestoreResultDto,
  VersionDto,
  VersionPreviewDto,
} from '@wp/core/contracts/floor';
import type { HallDto, HallSummaryDto } from '@wp/core/contracts/halls';
import { hallShape, type HallPart } from '@wp/core/floor';
import { printTheme } from '@wp/core/print';
import type { Prisma } from '@wp/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrintDataLoader } from '../../src/modules/print/data.js';
import { composeHtml } from '../../src/print/compose.js';
import { printStrings } from '../../src/print/strings.js';
import { ok } from './fixtures.js';
import {
  addElement,
  addEvent,
  createScene,
  ifMatch,
  payload,
  type Scene,
} from './floor-fixtures.js';
import { errorCode, startTestApp, weddingInput, type TestApp } from './harness.js';
import { studio, studioWedding, type Studio } from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const CUT: HallPart = { kind: 'cut', corner: 'nw', w: 500, h: 400 };
const ANNEX: HallPart = { kind: 'annex', side: 'bottom', offset: 600, length: 400, depth: 300 };
const SHAPE: HallPart[] = [CUT, ANNEX];

const reshape = async (scene: Scene, body: object, revision?: number) => {
  const current = revision ?? (await payload(scene)).plan.settingsRevision;
  return ifMatch<PlanResultDto>(scene.client, 'PATCH', `${scene.base}/floor`, current, body);
};

const versionsOf = (scene: Scene) => `${scene.base}/floor/versions`;

/** The stored snapshot of a version as an older release wrote it: no `parts` at all. */
async function forgetParts(versionId: string): Promise<void> {
  const version = await t.db.floorPlanVersion.findUniqueOrThrow({ where: { id: versionId } });
  const { parts: _, ...old } = version.snapshot as Record<string, unknown>;
  await t.db.floorPlanVersion.update({
    where: { id: versionId },
    data: { snapshot: old as Prisma.InputJsonValue },
  });
}

describe('the hall shape of a plan', () => {
  it('is changed with If-Match, stored as entered and kept by a size-only change', async () => {
    const scene = await createScene(t);
    const before = (await payload(scene)).plan;
    expect(before.parts).toEqual([]);

    const shaped = await ok(reshape(scene, { parts: SHAPE }, before.settingsRevision));
    expect(shaped.plan.parts).toEqual(SHAPE);
    expect(shaped.plan.settingsRevision).toBeGreaterThan(before.settingsRevision);
    expect((await payload(scene)).plan.parts).toEqual(SHAPE);

    const stale = await reshape(scene, { parts: [] }, before.settingsRevision);
    expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);

    const wider = await ok(reshape(scene, { widthCm: 2400 }));
    expect(wider.plan).toMatchObject({ widthCm: 2400, parts: SHAPE });
    expect((await payload(scene)).plan.parts).toEqual(SHAPE);
  });

  it('refuses two cuts in one corner and parts it does not know', async () => {
    const scene = await createScene(t);
    for (const parts of [
      [CUT, { ...CUT, w: 200 }],
      [{ kind: 'cut', corner: 'north', w: 300, h: 300 }],
      [{ ...ANNEX, depth: 10 }],
    ]) {
      const refused = await reshape(scene, { parts });
      expect([refused.status, errorCode(refused)]).toEqual([400, 'validation_failed']);
    }
    expect((await payload(scene)).plan.parts).toEqual([]);
  });

  it('reports a table standing in a cut corner as outside the hall', async () => {
    const scene = await createScene(t, { hall: { widthCm: 2000, heightCm: 1500 } });
    const cornered = await addElement(scene, { x: 200, y: 200 });
    await addElement(scene, { x: 1000, y: 800 });
    const shaped = await ok(reshape(scene, { parts: [CUT] }));
    expect(shaped.outOfHall).toEqual([cornered.id]);
  });

  it('reads a plan created before the column existed and broken JSON as a rectangle', async () => {
    const scene = await createScene(t);
    const eventId = await addEvent(t, scene.weddingId);
    // What the migration leaves on rows that existed before it: the column default.
    await t.db.$executeRaw`
      INSERT INTO "FloorPlan" ("id", "weddingId", "eventId", "widthCm", "heightCm", "updatedAt")
      VALUES (${`${eventId}-plan`}, ${scene.weddingId}, ${eventId}, 1800, 1200, now())`;
    const old = await ok(
      scene.client.get<FloorPayloadDto>(`/weddings/${scene.weddingId}/events/${eventId}/floor`),
    );
    expect(old.plan).toMatchObject({ widthCm: 1800, parts: [] });

    await t.db.floorPlan.update({
      where: { eventId: scene.eventId },
      data: { parts: { kind: 'cut' } },
    });
    expect((await payload(scene)).plan.parts).toEqual([]);
    await t.db.floorPlan.update({
      where: { eventId: scene.eventId },
      data: { parts: [CUT, { kind: 'cut', corner: 'nw', w: 1, h: 1 }, 'wall', ANNEX] },
    });
    expect((await payload(scene)).plan.parts).toEqual(SHAPE);
  });
});

describe('versions of a shaped hall', () => {
  it('save, preview and restore the shape, with the shape in the backup', async () => {
    const scene = await createScene(t);
    await ok(reshape(scene, { parts: SHAPE }));
    const saved = await ok(
      scene.client.post<VersionDto>(versionsOf(scene), { name: 'Форма' }),
      201,
    );
    await ok(reshape(scene, { parts: [] }));

    const preview = await ok(
      scene.client.get<VersionPreviewDto>(`${versionsOf(scene)}/${saved.id}`),
    );
    expect(preview.parts).toEqual(SHAPE);

    const restored = await ok(
      scene.client.post<RestoreResultDto>(`${versionsOf(scene)}/${saved.id}/restore`),
    );
    const now = (await payload(scene)).plan;
    expect(now.parts).toEqual(SHAPE);
    expect(now.settingsRevision).toBe(restored.revision);
    const backup = await t.db.floorPlanVersion.findUniqueOrThrow({
      where: { id: restored.backupVersionId },
    });
    expect((backup.snapshot as { parts?: unknown }).parts).toEqual([]);
  });

  it('read a snapshot saved before hall shapes as a rectangle, also when restored', async () => {
    const scene = await createScene(t);
    const saved = await ok(scene.client.post<VersionDto>(versionsOf(scene), {}), 201);
    await forgetParts(saved.id);
    await ok(reshape(scene, { parts: SHAPE }));

    const preview = await ok(
      scene.client.get<VersionPreviewDto>(`${versionsOf(scene)}/${saved.id}`),
    );
    expect(preview.parts).toEqual([]);
    await ok(scene.client.post(`${versionsOf(scene)}/${saved.id}/restore`));
    expect((await payload(scene)).plan.parts).toEqual([]);
  });
});

describe('hall templates with a shape', () => {
  const hallPath = (s: Studio, id: string) => `${s.base}/halls/${id}`;
  const change = (s: Studio, hall: { id: string; revision: number }, body: object) =>
    s.client.request<HallDto>('PATCH', hallPath(s, hall.id), body, {
      'if-match': `"${hall.revision}"`,
    });

  /** A studio wedding with a banquet whose plan has the given shape. */
  async function shapedWedding(s: Studio, parts: HallPart[]) {
    const weddingId = await studioWedding(s, {
      events: [{ kind: 'banquet', startTime: '16:00' }],
    });
    const { id: eventId } = await t.db.event.findFirstOrThrow({ where: { weddingId } });
    const base = `/weddings/${weddingId}/events/${eventId}`;
    const { plan } = await ok(s.client.request<FloorPayloadDto>('PUT', `${base}/floor`, {}));
    await ok(
      s.client.request(
        'PATCH',
        `${base}/floor`,
        { parts },
        {
          'if-match': `"${plan.settingsRevision}"`,
        },
      ),
    );
    return { weddingId, eventId, base };
  }

  const partsAt = async (s: Studio, base: string) =>
    (await ok(s.client.get<FloorPayloadDto>(`${base}/floor`))).plan.parts;

  it('are created and changed with a shape, and a change without one keeps it', async () => {
    const s = await studio(t);
    const plain = await ok(s.client.post<HallDto>(`${s.base}/halls`, { name: 'Проста' }), 201);
    expect(plain.parts).toEqual([]);

    const hall = await ok(
      s.client.post<HallDto>(`${s.base}/halls`, { name: 'Форма', parts: SHAPE }),
      201,
    );
    expect(hall.parts).toEqual(SHAPE);
    const renamed = await ok(change(s, hall, { name: 'Тераса' }));
    expect(renamed.parts).toEqual(SHAPE);
    const { halls } = await ok(s.client.get<{ halls: HallSummaryDto[] }>(`${s.base}/halls`));
    expect(halls.find((h) => h.id === hall.id)!.parts).toEqual(SHAPE);

    const refused = await change(s, renamed, { parts: [CUT, CUT] });
    expect([refused.status, errorCode(refused)]).toEqual([400, 'validation_failed']);
    const cleared = await ok(change(s, renamed, { parts: [] }));
    expect(cleared.parts).toEqual([]);
  });

  it('are taken from a plan with its shape and put onto plans with it', async () => {
    const s = await studio(t);
    const source = await shapedWedding(s, SHAPE);
    const hall = await ok(
      s.client.post<HallDto>(`${s.base}/halls/from-plan`, {
        name: 'З весілля',
        weddingId: source.weddingId,
        eventId: source.eventId,
      }),
      201,
    );
    expect(hall.parts).toEqual(SHAPE);

    // Onto an existing plan with another shape: the template's shape replaces it.
    const target = await shapedWedding(s, [{ kind: 'cut', corner: 'se', w: 300, h: 300 }]);
    const body = { weddingId: target.weddingId, eventId: target.eventId };
    await ok(s.client.post(`${hallPath(s, hall.id)}/apply?confirm=true`, body));
    expect(await partsAt(s, target.base)).toEqual(SHAPE);

    // Onto an event without a plan yet.
    const empty = await studioWedding(s, { events: [{ kind: 'banquet', startTime: '16:00' }] });
    const { id: eventId } = await t.db.event.findFirstOrThrow({ where: { weddingId: empty } });
    await ok(s.client.post(`${hallPath(s, hall.id)}/apply`, { weddingId: empty, eventId }));
    expect(await partsAt(s, `/weddings/${empty}/events/${eventId}`)).toEqual(SHAPE);

    // A rectangular template makes the plan rectangular again.
    const plain = await ok(s.client.post<HallDto>(`${s.base}/halls`, { name: 'Проста' }), 201);
    await ok(s.client.post(`${hallPath(s, plain.id)}/apply?confirm=true`, body));
    expect(await partsAt(s, target.base)).toEqual([]);
  });

  it('give a new wedding its shape, and so does duplicating a wedding', async () => {
    const s = await studio(t);
    const hall = await ok(
      s.client.post<HallDto>(`${s.base}/halls`, { name: 'Форма', parts: SHAPE }),
      201,
    );
    const wedding = await ok(
      s.client.post<{ id: string }>(`${s.base}/weddings`, {
        ...weddingInput,
        events: [{ kind: 'banquet', startTime: '16:00' }],
        hallTemplateId: hall.id,
      }),
      201,
    );
    const created = await t.db.floorPlan.findFirstOrThrow({ where: { weddingId: wedding.id } });
    expect(created.parts).toEqual(SHAPE);

    const copy = await ok(
      s.client.post<{ id: string }>(`${s.base}/weddings/${wedding.id}/duplicate`, {
        partner1Name: 'Леся',
        partner2Name: 'Іван',
        date: '2031-07-20',
      }),
      201,
    );
    const copied = await t.db.floorPlan.findFirstOrThrow({ where: { weddingId: copy.id } });
    expect(copied.parts).toEqual(SHAPE);
  });
});

describe('printing a shaped hall', () => {
  const context = {
    locale: 'uk' as const,
    strings: printStrings('uk'),
    theme: printTheme('olive'),
    couple: ['Олена', 'Тарас'] as [string, string],
    watermark: null,
  };
  const options = { paper: 'a3' as const, names: false, dietary: false, allergyNames: false };

  const load = (scene: Scene, versionId: string | null) =>
    t.app.get(PrintDataLoader).load({
      weddingId: scene.weddingId,
      eventId: scene.eventId,
      versionId,
      timezone: 'Europe/Kyiv',
      locale: 'uk',
      dietary: false,
    });

  const wallOf = (outline: readonly { x: number; y: number }[]) =>
    `d="M ${outline.map((p) => `${p.x} ${p.y}`).join(' L ')} Z"`;

  it('draws the wall along the outline, now and from a version', async () => {
    const scene = await createScene(t, { hall: { widthCm: 2000, heightCm: 1500 } });
    await addElement(scene, { x: 1000, y: 800 });
    await ok(reshape(scene, { parts: SHAPE }));
    const saved = await ok(scene.client.post<VersionDto>(versionsOf(scene), {}), 201);
    const outline = hallShape({ widthCm: 2000, heightCm: 1500, parts: SHAPE }).outline;
    expect(outline.length).toBeGreaterThan(4);

    for (const versionId of [null, saved.id]) {
      const data = await load(scene, versionId);
      expect(data.events[0]!.hall!.parts).toEqual(SHAPE);
      const html = composeHtml('floor_plan', data, options, context)!;
      const wall = /<path [^>]*data-role="wall"[^>]*>/.exec(html)?.[0];
      expect(wall).toContain(wallOf(outline));
    }
  });

  it('draws a version saved before hall shapes as a rectangle', async () => {
    const scene = await createScene(t, { hall: { widthCm: 2000, heightCm: 1500 } });
    const saved = await ok(scene.client.post<VersionDto>(versionsOf(scene), {}), 201);
    await forgetParts(saved.id);
    await ok(reshape(scene, { parts: SHAPE }));

    const data = await load(scene, saved.id);
    expect(data.events[0]!.hall!.parts).toEqual([]);
    const html = composeHtml('floor_plan', data, options, context)!;
    expect(html).toMatch(/<path d="M 0 0 L 2000 0 L 2000 1500 L 0 1500 Z"[^>]*data-role="wall"/);
  });
});

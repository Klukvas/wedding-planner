import type {
  BulkMoveResultDto,
  ElementDto,
  ElementResultDto,
  FloorChangesDto,
  FloorPayloadDto,
  PlanResultDto,
  RestoreResultDto,
  VersionDto,
  VersionPreviewDto,
} from '@wp/core/contracts/floor';
import type { RuleResultDto, SeatingResultDto } from '@wp/core/contracts/seating';
import { seatsOf } from '@wp/core/floor';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VersionsService } from '../../src/modules/floor/versions.service.js';
import { lockWedding } from '../../src/infra/transaction.js';
import {
  addElement,
  addEvent,
  addGuests,
  assign,
  createScene,
  ifMatch,
  payload,
  seatAt,
  seats,
  signUp,
  type Scene,
} from './floor-fixtures.js';
import { errorCode, startTestApp, type Client, type Reply, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const elementPath = (scene: Scene, id: string) => `${scene.base}/floor/elements/${id}`;

const patch = (
  scene: Scene,
  element: { id: string; revision: number },
  body: unknown,
  client = scene.client,
) =>
  ifMatch<ElementResultDto>(
    client,
    'PATCH',
    elementPath(scene, element.id),
    element.revision,
    body,
  );

const changes = async (scene: Scene, since: number) =>
  (await scene.client.get<FloorChangesDto>(`${scene.base}/floor/changes?since=${since}`)).body;

async function partner(scene: Scene): Promise<Client> {
  const other = await signUp(t);
  await t.db.weddingMember.create({
    data: { weddingId: scene.weddingId, userId: other.userId, role: 'couple' },
  });
  return other.client;
}

/**
 * The couple, the other partner and two helpers. One person runs at most three writes at once
 * (common/write-admission), so a race of many parallel writes needs several of them.
 */
async function editors(scene: Scene): Promise<Client[]> {
  const people = [scene.client, await partner(scene)];
  for (let i = 0; i < 2; i += 1) {
    const helper = await signUp(t);
    await t.db.weddingMember.create({
      data: {
        weddingId: scene.weddingId,
        userId: helper.userId,
        role: 'helper',
        sections: ['seating'],
      },
    });
    people.push(helper.client);
  }
  return people;
}

describe('access', () => {
  it('follows the seating section of the wedding', async () => {
    const scene = await createScene(t);
    const floor = `${scene.base}/floor`;
    const helper = await signUp(t);
    const member = await t.db.weddingMember.create({
      data: {
        weddingId: scene.weddingId,
        userId: helper.userId,
        role: 'helper',
        sections: ['guests'],
      },
    });
    expect((await helper.client.get(floor)).status).toBe(403);
    expect((await assign(scene, [{ guestId: 'x', to: null }], helper.client)).status).toBe(403);
    await t.db.weddingMember.update({ where: { id: member.id }, data: { sections: ['seating'] } });
    const element = await addElement(scene, {}, helper.client);
    expect((await payload(scene, helper.client)).canWrite).toBe(true);
    const removed = await ifMatch(
      helper.client,
      'DELETE',
      elementPath(scene, element.id),
      element.revision,
    );
    expect(removed.status).toBe(200);

    const stranger = await signUp(t);
    for (const reply of [
      await stranger.client.get(floor),
      await stranger.client.request('PUT', floor, {}),
      await assign(scene, [{ guestId: 'x', to: null }], stranger.client),
    ]) {
      expect(reply.status).toBe(404);
    }
    expect((await t.client().get(floor)).status).toBe(401);

    // Another wedding of the same kind of user cannot reach this plan through its own id.
    const other = await createScene(t);
    const crossed = `/weddings/${other.weddingId}/events/${scene.eventId}/floor`;
    expect((await other.client.get(crossed)).status).toBe(404);
    expect((await other.client.request('PUT', crossed, {})).status).toBe(404);
    const foreignElement = await addElement(scene);
    expect((await patch(other, foreignElement, { x: 1 })).status).toBe(404);
  });

  it('is read-only for an archived wedding and for a studio without a subscription', async () => {
    const scene = await createScene(t);
    const element = await addElement(scene);
    const organizer = await signUp(t);
    const studio = await t.db.studio.create({
      data: {
        name: 'Studio',
        contactEmail: 's@example.test',
        members: { create: { userId: organizer.userId, role: 'owner' } },
      },
    });
    await t.db.weddingStudioLink.create({
      data: { weddingId: scene.weddingId, studioId: studio.id },
    });
    expect((await payload(scene, organizer.client)).canWrite).toBe(false);
    const denied = await patch(scene, element, { x: 600 }, organizer.client);
    expect([denied.status, errorCode(denied)]).toEqual([403, 'read_only']);
    await t.db.studioSubscription.create({
      data: {
        studioId: studio.id,
        planKey: 'studio_pro',
        interval: 'month',
        currency: 'USD',
        status: 'active',
        provider: 'fake',
        providerSubscriptionId: `sub-${studio.id}`,
        currentPeriodEnd: new Date('2031-01-01T00:00:00Z'),
      },
    });
    expect((await patch(scene, element, { x: 600 }, organizer.client)).status).toBe(200);

    await t.db.wedding.update({
      where: { id: scene.weddingId },
      data: { date: new Date('2020-01-01') },
    });
    const archived = await scene.client.post(`${scene.base}/floor/elements`, {
      type: 'round',
      x: 1,
      y: 1,
    });
    expect([archived.status, errorCode(archived)]).toEqual([403, 'read_only']);
    expect((await scene.client.get(`${scene.base}/floor`)).status).toBe(200);
  });
});

describe('plan and elements', () => {
  it('creates one plan per event, also under parallel requests', async () => {
    const scene = await createScene(t);
    const people = await editors(scene);
    // One round loses the race only now and then, so it runs on several new events.
    for (let round = 0; round < 8; round += 1) {
      const eventId = await addEvent(t, scene.weddingId);
      const floor = `/weddings/${scene.weddingId}/events/${eventId}/floor`;
      expect((await scene.client.get(floor)).status).toBe(404);
      const replies = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          people[i % people.length]!.request<FloorPayloadDto>('PUT', floor, { widthCm: 3000 }),
        ),
      );
      expect(new Set(replies.map((r) => r.body.plan.id)).size).toBe(1);
      expect(replies[0]!.body.plan).toMatchObject({ widthCm: 3000, heightCm: 1500, gridCm: 20 });
    }
  });

  it('fills defaults, validates the shape and requires If-Match', async () => {
    const scene = await createScene(t);
    const first = await addElement(scene);
    expect(first).toMatchObject({ w: 180, h: 180, seatCount: 9, tableLabel: '1', zIndex: 0 });
    const banquet = await addElement(scene, { type: 'banquet', x: 1200 });
    expect(banquet).toMatchObject({ seatCount: 16, tableLabel: '2', shapeParams: { modules: 2 } });
    const stage = await addElement(scene, { type: 'stage', text: 'Сцена', tableLabel: '9' });
    expect(stage).toMatchObject({ seatCount: 0, tableLabel: null, text: 'Сцена' });

    const bad = await scene.client.post(`${scene.base}/floor/elements`, {
      type: 'round',
      x: 0,
      y: 0,
      seatCount: 40,
    });
    expect([bad.status, errorCode(bad)]).toEqual([400, 'validation_failed']);
    expect((await patch(scene, first, { seatCount: 30 })).status).toBe(400);
    expect((await patch(scene, stage, { type: 'round' })).status).toBe(400);
    const missing = await scene.client.patch(elementPath(scene, first.id), { x: 1 });
    expect(missing.status).toBe(400);

    const moved = await patch(scene, first, { x: 700, rotation: -90 });
    expect(moved.body.element).toMatchObject({ x: 700, rotation: 270 });
    expect(moved.body.element.revision).toBeGreaterThan(first.revision);
    const stale = await patch(scene, first, { x: 800 });
    expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
    expect(
      (stale.body as unknown as { error: { details: { element: ElementDto } } }).error.details
        .element,
    ).toEqual(moved.body.element);
  });

  it('duplicates with the same number and moves a group atomically', async () => {
    const scene = await createScene(t);
    const table = await addElement(scene, { tableLabel: '12', seatCount: 6 });
    const copy = (
      await scene.client.post<ElementResultDto>(`${elementPath(scene, table.id)}/duplicate`)
    ).body.element;
    expect(copy).toMatchObject({ tableLabel: '12', seatCount: 6, x: 540, y: 540 });
    expect(copy.id).not.toBe(table.id);

    const moves = (revision: number) => ({
      moves: [
        { id: table.id, revision: table.revision, x: 100, y: 100 },
        { id: copy.id, revision, x: 900, y: 100 },
      ],
    });
    const rejected = await scene.client.post(`${scene.base}/floor/elements/bulk`, moves(0));
    expect(rejected.status).toBe(409);
    expect((await payload(scene)).elements.map((e) => e.x).sort()).toEqual([500, 540]);
    const moved = await scene.client.post(
      `${scene.base}/floor/elements/bulk`,
      moves(copy.revision),
    );
    expect(moved.status).toBe(200);
    expect((await payload(scene)).elements.map((e) => e.x).sort()).toEqual([100, 900]);
  });

  it('keeps elements outside a smaller hall and reports them', async () => {
    const scene = await createScene(t);
    const near = await addElement(scene, { x: 300, y: 300 });
    const far = await addElement(scene, { x: 1800, y: 1200 });
    const { plan } = await payload(scene);
    const floor = `${scene.base}/floor`;
    const smaller = await ifMatch<PlanResultDto>(
      scene.client,
      'PATCH',
      floor,
      plan.settingsRevision,
      { widthCm: 1000, heightCm: 800 },
    );
    expect(smaller.body.outOfHall).toEqual([far.id]);
    expect((await payload(scene)).elements.map((e) => e.id)).toEqual([near.id, far.id]);
    const stale = await ifMatch(scene.client, 'PATCH', floor, plan.settingsRevision, {
      widthCm: 1200,
    });
    expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
  });

  it('sends lost seats to the list and gives them back on undo', async () => {
    const scene = await createScene(t, { households: [8] });
    const [a, , , d, , , g, h] = scene.households[0]!.guests as [string, ...string[]];
    const table = await addElement(scene, { seatCount: 8, tableLabel: '3' });
    const seated = await assign(
      scene,
      [a, d!, g!, h!].map((guestId, i) => ({ guestId, to: seatAt(table, [0, 3, 6, 7][i]!) })),
    );
    expect(seated.status).toBe(200);

    const shrunk = await patch(scene, table, { seatCount: 4 });
    expect(shrunk.body.assignments.map((x) => x.displacedFrom?.seatIndex).sort()).toEqual([6, 7]);
    let now = await payload(scene);
    expect(Object.keys(seats(now.assignments)).sort()).toEqual([a, d].sort());
    expect(now.assignments.find((x) => x.guestId === g)).toEqual({
      guestId: g,
      seat: null,
      displacedFrom: { elementId: table.id, seatIndex: 6, label: '3' },
    });

    const grown = await patch(scene, shrunk.body.element, { seatCount: 8 });
    expect(grown.body.assignments.map((x) => x.seat?.seatIndex).sort()).toEqual([6, 7]);

    // A shape change keeps the number and the seats that still exist.
    const rect = await patch(scene, grown.body.element, { type: 'rect', w: 200, h: 100 });
    expect(rect.body.element).toMatchObject({ type: 'rect', tableLabel: '3', seatCount: 8 });

    const deleted = await ifMatch<ElementResultDto>(
      scene.client,
      'DELETE',
      elementPath(scene, table.id),
      rect.body.element.revision,
    );
    expect(deleted.body.element.deleted).toBe(true);
    now = await payload(scene);
    expect(now.elements).toEqual([]);
    expect(seats(now.assignments)).toEqual({});
    expect(now.assignments).toHaveLength(4);

    const restored = await ifMatch<ElementResultDto>(
      scene.client,
      'POST',
      `${elementPath(scene, table.id)}/restore`,
      deleted.body.element.revision,
    );
    expect(restored.status).toBe(200);
    expect(seats((await payload(scene)).assignments)).toEqual({
      [a]: `${table.id}:0`,
      [d!]: `${table.id}:3`,
      [g!]: `${table.id}:6`,
      [h!]: `${table.id}:7`,
    });
  });
});

describe('two editors', () => {
  it('loses nothing in 100 parallel edits of different elements', async () => {
    const scene = await createScene(t);
    const second = await partner(scene);
    const elements: ElementDto[] = [];
    for (let i = 0; i < 100; i += 1) {
      elements.push(await addElement(scene, { type: 'column', x: i * 10, y: 100 }));
    }
    const since = (await payload(scene)).plan.revision;
    const replies = await Promise.all(
      elements.map((e, i) => patch(scene, e, { y: 1000 + i }, i % 2 ? second : scene.client)),
    );
    expect(replies.map((r) => r.status)).toEqual(Array(100).fill(200));
    const after = new Map((await payload(scene)).elements.map((e) => [e.id, e.y]));
    expect(elements.map((e) => after.get(e.id))).toEqual(elements.map((_, i) => 1000 + i));
    const feed = await changes(scene, since);
    expect(feed.revision).toBe(since + 100);
    expect(feed.elements).toHaveLength(100);
  });

  it('rejects all but one of 100 stale edits of one element', async () => {
    const scene = await createScene(t);
    const second = await partner(scene);
    const element = await addElement(scene, { type: 'column' });
    const replies = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        patch(scene, element, { x: 1000 + i }, i % 2 ? second : scene.client),
      ),
    );
    const winners = replies.filter((r) => r.status === 200);
    expect(winners).toHaveLength(1);
    expect(replies.filter((r) => errorCode(r) === 'stale_version')).toHaveLength(99);
    expect((await payload(scene)).elements[0]).toEqual(winners[0]!.body.element);
  });

  it('loses no update when both editors retry on the same element', async () => {
    const scene = await createScene(t);
    const second = await partner(scene);
    const contested = await addElement(scene, { type: 'column' });
    const own = [
      await addElement(scene, { type: 'column', x: 100 }),
      await addElement(scene, { type: 'column', x: 200 }),
    ];
    const conflicts = { contested: 0, own: 0 };
    const edit = async (client: Client, mine: ElementDto) => {
      let seen = contested;
      let separate = mine;
      for (let i = 0; i < 50; i += 1) {
        const [ownReply] = [await patch(scene, separate, { zIndex: i + 1 }, client)];
        if (ownReply.status === 200) separate = ownReply.body.element;
        else conflicts.own += 1;
        // Increment the shared counter, reloading whenever the partner was faster.
        for (;;) {
          const reply: Reply<ElementResultDto> = await patch(
            scene,
            seen,
            { zIndex: seen.zIndex + 1 },
            client,
          );
          if (reply.status === 200) {
            seen = reply.body.element;
            break;
          }
          expect(errorCode(reply)).toBe('stale_version');
          conflicts.contested += 1;
          seen = (reply.body as unknown as { error: { details: { element: ElementDto } } }).error
            .details.element;
        }
      }
    };
    // The counter element starts above the columns, so measure from its own value.
    const start = contested.zIndex;
    await Promise.all([edit(scene.client, own[0]!), edit(second, own[1]!)]);
    const after = new Map((await payload(scene)).elements.map((e) => [e.id, e.zIndex]));
    expect(after.get(contested.id)).toBe(start + 100);
    expect([after.get(own[0]!.id), after.get(own[1]!.id)]).toEqual([50, 50]);
    expect(conflicts.own).toBe(0);
    expect(conflicts.contested).toBeGreaterThan(0);
  });

  it('never seats a guest on a chair that is being removed', async () => {
    const scene = await createScene(t, { households: [4] });
    const guests = scene.households[0]!.guests;
    const people = await editors(scene);
    let table = await addElement(scene, { seatCount: 8 });
    for (let round = 0; round < 15; round += 1) {
      const [resized, ...seated] = await Promise.all([
        patch(scene, table, { seatCount: 2 }),
        ...guests.map((guestId, i) =>
          assign(scene, [{ guestId, to: seatAt(table, 4 + i) }], people[(i + 1) % people.length]),
        ),
      ]);
      expect(resized.status).toBe(200);
      for (const reply of seated) expect([200, 409]).toContain(reply.status);
      const now = await payload(scene);
      expect(now.assignments.filter((a) => a.seat && a.seat.seatIndex >= 2)).toEqual([]);
      // Everyone seated before the resize is on the list, nobody silently vanished.
      expect(now.assignments.filter((a) => a.displacedFrom)).toHaveLength(
        seated.filter((r) => r.status === 200).length,
      );
      for (const guestId of guests) await assign(scene, [{ guestId, to: null }]);
      table = (await patch(scene, resized.body.element, { seatCount: 8 })).body.element;
    }
  });

  it('gives a gapless change feed with tombstones while others write', async () => {
    const scene = await createScene(t, { households: [6] });
    const table = await addElement(scene);
    const guests = scene.households[0]!.guests;
    let since = 0;
    const elements = new Map<string, ElementDto>();
    const assignments = new Map<string, FloorPayloadDto['assignments'][number]>();
    const poll = async () => {
      const feed = await changes(scene, since);
      expect(feed.revision).toBeGreaterThanOrEqual(since);
      for (const element of feed.elements) elements.set(element.id, element);
      for (const a of feed.assignments) assignments.set(a.guestId, a);
      since = feed.revision;
    };
    let writing = true;
    const reader = (async () => {
      while (writing) await poll();
    })();
    const create = async (i: number) => {
      const element = await addElement(scene, { type: 'column', x: i * 20 });
      if (i % 3 === 0) {
        await ifMatch(scene.client, 'DELETE', elementPath(scene, element.id), element.revision);
      }
    };
    await Promise.all([
      ...Array.from({ length: 30 }, (_, i) => create(i)),
      ...guests.map(async (guestId, i) => {
        await assign(scene, [{ guestId, to: seatAt(table, i) }]);
        if (i % 2) await assign(scene, [{ guestId, expect: seatAt(table, i), to: null }]);
      }),
    ]);
    writing = false;
    await reader;
    await poll();

    const now = await payload(scene);
    expect(since).toBe(now.plan.revision);
    const live = [...elements.values()].filter((e) => !e.deleted);
    expect(live.map((e) => e.id).sort()).toEqual(now.elements.map((e) => e.id).sort());
    expect([...elements.values()].filter((e) => e.deleted)).toHaveLength(10);
    expect(seats([...assignments.values()])).toEqual(seats(now.assignments));
    expect([...assignments.values()].filter((a) => !a.seat && !a.displacedFrom)).toHaveLength(3);
  });
});

describe('versions', () => {
  it('saves, previews and restores a layout with its seating and rules', async () => {
    const scene = await createScene(t, { households: [2, 2] });
    const [first, second] = scene.households;
    const [a, b] = first!.guests as [string, string];
    const [c, d] = second!.guests as [string, string];
    const table = await addElement(scene, { seatCount: 8 });
    const column = await addElement(scene, { type: 'column', x: 100 });
    await assign(scene, [
      { guestId: a, to: seatAt(table, 0) },
      { guestId: b, to: seatAt(table, 1) },
      { guestId: c, to: seatAt(table, 2) },
    ]);
    const rule = await scene.client.post<RuleResultDto>(`${scene.base}/seating/rules`, {
      type: 'together',
      members: [{ guestId: a }, { guestId: c }],
    });
    const versions = `${scene.base}/floor/versions`;
    const saved = (await scene.client.post<VersionDto>(versions, { name: 'Перший варіант' })).body;
    expect(saved).toMatchObject({ reason: 'manual', name: 'Перший варіант' });

    // Change everything: move and remove elements, reseat, drop the rule, lose a guest.
    await patch(scene, table, { x: 900, seatCount: 6 });
    await ifMatch(scene.client, 'DELETE', elementPath(scene, column.id), column.revision);
    const extra = await addElement(scene, { x: 1500 });
    await assign(scene, [
      { guestId: a, expect: seatAt(table, 0), to: seatAt(extra, 0) },
      { guestId: d, to: seatAt(table, 3) },
    ]);
    await ifMatch(
      scene.client,
      'DELETE',
      `${scene.base}/seating/rules/${rule.body.rule.id}`,
      (await payload(scene)).rules[0]!.revision,
    );
    await t.db.guest.update({ where: { id: b }, data: { deletedAt: new Date() } });

    const preview = (await scene.client.get<VersionPreviewDto>(`${versions}/${saved.id}`)).body;
    expect(preview.elements).toHaveLength(2);
    expect(preview.missingGuestIds).toEqual([b]);

    const before = (await payload(scene)).plan.revision;
    const restored = await scene.client.post<RestoreResultDto>(`${versions}/${saved.id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.revision).toBeGreaterThan(before);
    expect(restored.body.skippedGuestIds).toEqual([b]);

    const now = await payload(scene);
    expect(now.elements.map((e) => [e.id, e.x, e.seatCount])).toEqual([
      [table.id, 500, 8],
      [column.id, 100, 0],
    ]);
    expect(now.elements.every((e) => e.revision === restored.body.revision)).toBe(true);
    expect(seats(now.assignments)).toEqual({ [a]: `${table.id}:0`, [c]: `${table.id}:2` });
    // Seated after the version was saved: on the list, not silently gone.
    expect(now.assignments.find((x) => x.guestId === d)!.displacedFrom).toMatchObject({
      seatIndex: 3,
    });
    expect(now.rules.map((r) => r.id)).toEqual([rule.body.rule.id]);
    const feed = await changes(scene, before);
    expect(feed.elements.find((e) => e.id === extra.id)!.deleted).toBe(true);

    const list = (await scene.client.get<{ versions: VersionDto[] }>(versions)).body.versions;
    expect(list.map((v) => v.reason)).toEqual(['before_restore', 'manual']);
    expect(list[0]!.id).toBe(restored.body.backupVersionId);
  });

  it('reuses the export snapshot of an unchanged plan', async () => {
    const scene = await createScene(t);
    await addElement(scene);
    const service = t.app.get(VersionsService);
    const first = await service.snapshotForExport(scene.weddingId, scene.eventId, scene.userId);
    const again = await service.snapshotForExport(scene.weddingId, scene.eventId);
    expect(again.id).toBe(first.id);
    await addElement(scene);
    const next = await service.snapshotForExport(scene.weddingId, scene.eventId);
    expect(next.id).not.toBe(first.id);
  });
});

describe('speed', () => {
  it('returns a 40-table, 400-seat plan in one quick request', async () => {
    const scene = await createScene(t, { hall: { widthCm: 4000, heightCm: 3000 } });
    await addGuests(
      t,
      scene,
      Array.from({ length: 100 }, () => 4),
    );
    const plan = await t.db.floorPlan.findUniqueOrThrow({ where: { eventId: scene.eventId } });
    const tables = Array.from({ length: 40 }, (_, i) => ({
      id: `${scene.eventId}-t${i}`,
      weddingId: scene.weddingId,
      planId: plan.id,
      type: 'round' as const,
      x: 200 + (i % 8) * 450,
      y: 200 + Math.floor(i / 8) * 450,
      w: 180,
      h: 180,
      seatCount: 10,
      tableLabel: String(i + 1),
      revision: 1,
    }));
    await t.db.floorElement.createMany({ data: tables });
    const guests = scene.households.flatMap((h) => h.guests);
    await t.db.seatAssignment.createMany({
      data: guests.map((guestId, i) => ({
        weddingId: scene.weddingId,
        eventId: scene.eventId,
        guestId,
        elementId: tables[Math.floor(i / 10)]!.id,
        seatIndex: i % 10,
        revision: 1,
      })),
    });
    const timed = async (run: (i: number) => Promise<unknown>) => {
      const times: number[] = [];
      for (let i = 0; i < 15; i += 1) {
        const started = performance.now();
        await run(i);
        times.push(performance.now() - started);
      }
      return times.sort((a, b) => a - b)[7]!;
    };
    const full = await timed(async () =>
      expect((await payload(scene)).assignments).toHaveLength(400),
    );
    const poll = await timed(() => changes(scene, plan.revision));
    const move = await timed(async (i) => {
      const reply = await ifMatch(scene.client, 'PATCH', elementPath(scene, tables[i]!.id), 1, {
        x: 210,
      });
      expect(reply.status).toBe(200);
    });
    console.info(
      `floor median of 15: payload ${full.toFixed(0)} ms, idle poll ${poll.toFixed(0)} ms, ` +
        `element patch ${move.toFixed(0)} ms`,
    );
    expect(full).toBeLessThan(150);
  });
});

const downgrade = (scene: Scene) =>
  t.db.payment.updateMany({
    where: { weddingId: scene.weddingId },
    data: { status: 'refunded' },
  });

const addTables = async (scene: Scene, count: number) => {
  const tables: ElementDto[] = [];
  for (let i = 0; i < count; i += 1) tables.push(await addElement(scene, { x: 250 * i }));
  return tables;
};

const remove = async (scene: Scene, element: ElementDto) =>
  (
    await ifMatch<ElementResultDto>(
      scene.client,
      'DELETE',
      elementPath(scene, element.id),
      element.revision,
    )
  ).body.element;

const undoRemove = (scene: Scene, element: ElementDto) =>
  ifMatch<ElementResultDto>(
    scene.client,
    'POST',
    `${elementPath(scene, element.id)}/restore`,
    element.revision,
  );

const saveVersion = async (scene: Scene, name?: string) =>
  (await scene.client.post<VersionDto>(`${scene.base}/floor/versions`, { name })).body;

const restoreVersion = (scene: Scene, id: string) =>
  scene.client.post<RestoreResultDto>(`${scene.base}/floor/versions/${id}/restore`);

describe('table quota locking', () => {
  const waiting = async () => {
    for (let tries = 0; tries < 200; tries += 1) {
      const [row] = await t.db.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row!.n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the request never waited for the wedding');
  };

  /** Guest deletion holds the wedding and then asks for the plans; floor writes must agree. */
  async function whileWeddingIsLocked(scene: Scene, request: () => Promise<Reply>) {
    let reply: Promise<Reply> | undefined;
    await t.db.$transaction(
      async (tx) => {
        await lockWedding(tx, scene.weddingId);
        reply = request();
        await waiting();
        await tx.$queryRaw`
          SELECT 1 FROM "FloorPlan" WHERE "weddingId" = ${scene.weddingId} FOR UPDATE NOWAIT`;
      },
      { timeout: 20_000 },
    );
    return (await reply!).status;
  }

  it('takes the wedding before the plan whenever tables are counted', async () => {
    const scene = await createScene(t, { full: false });
    const table = await addElement(scene);
    const version = await saveVersion(scene);
    const create = () =>
      scene.client.post(`${scene.base}/floor/elements`, { type: 'round', x: 900, y: 500 });
    expect(await whileWeddingIsLocked(scene, create)).toBe(201);
    const duplicate = () => scene.client.post(`${elementPath(scene, table.id)}/duplicate`);
    expect(await whileWeddingIsLocked(scene, duplicate)).toBe(201);
    const gone = await remove(scene, table);
    expect(await whileWeddingIsLocked(scene, () => undoRemove(scene, gone))).toBe(200);
    expect(await whileWeddingIsLocked(scene, () => restoreVersion(scene, version.id))).toBe(200);
  });
});

describe('undo after a downgrade', () => {
  it('brings deleted tables back, but never more than there were', async () => {
    const scene = await createScene(t);
    const tables = await addTables(scene, 7);
    await downgrade(scene);
    const first = await remove(scene, tables[1]!);
    const second = await remove(scene, tables[2]!);
    expect((await undoRemove(scene, second)).status).toBe(200);
    expect((await undoRemove(scene, first)).status).toBe(200);
    expect((await payload(scene)).limits.tables).toBe(7);

    const free = await createScene(t, { full: false });
    const five = await addTables(free, 5);
    const removed = await remove(free, five[0]!);
    await addElement(free, { x: 1500 });
    const over = await undoRemove(free, removed);
    expect([over.status, errorCode(over)]).toEqual([403, 'plan_limit_reached']);
  });

  it('restores versions up to the tables they had, not beyond the wedding total', async () => {
    const scene = await createScene(t);
    const empty = await saveVersion(scene, 'empty');
    await addTables(scene, 7);
    const full = await saveVersion(scene, 'full');
    await downgrade(scene);
    expect((await restoreVersion(scene, full.id)).status).toBe(200);

    const cleared = await restoreVersion(scene, empty.id);
    expect((await restoreVersion(scene, cleared.body.backupVersionId)).status).toBe(200);
    expect((await payload(scene)).limits.tables).toBe(7);

    // Tables moved to another plan in between must not be doubled by restoring.
    await restoreVersion(scene, empty.id);
    const eventId = await addEvent(t, scene.weddingId);
    const elsewhere = { ...scene, base: `/weddings/${scene.weddingId}/events/${eventId}` };
    await elsewhere.client.request('PUT', `${elsewhere.base}/floor`, {});
    await addTables(elsewhere, 5);
    const over = await restoreVersion(scene, full.id);
    expect([over.status, errorCode(over)]).toEqual([403, 'plan_limit_reached']);
    const preview = await scene.client.get(`${scene.base}/floor/versions/${full.id}`);
    expect(preview.body).not.toHaveProperty('weddingTables');
  });
});

describe('saved versions', () => {
  it('keeps guests who had lost their seat on the list', async () => {
    const scene = await createScene(t, { households: [1] });
    const guestId = scene.households[0]!.guests[0]!;
    const table = await addElement(scene, { seatCount: 8, tableLabel: '4' });
    const version = await saveVersion(scene);
    await assign(scene, [{ guestId, to: seatAt(table, 6) }]);
    await patch(scene, table, { seatCount: 4 });
    expect((await restoreVersion(scene, version.id)).status).toBe(200);
    expect((await payload(scene)).assignments).toEqual([
      { guestId, seat: null, displacedFrom: { elementId: table.id, seatIndex: 6, label: '4' } },
    ]);
  });

  it('are deleted only inside their own plan', async () => {
    const scene = await createScene(t);
    const version = await saveVersion(scene, 'old');
    const path = (of: Scene) => `${of.base}/floor/versions/${version.id}`;
    const other = await createScene(t);
    expect((await other.client.request('DELETE', path(other))).status).toBe(404);
    expect((await other.client.request('DELETE', path(scene))).status).toBe(404);
    expect((await scene.client.request('DELETE', path(scene))).status).toBe(204);
    expect((await scene.client.request('DELETE', path(scene))).status).toBe(404);
    const list = await scene.client.get<{ versions: VersionDto[] }>(`${scene.base}/floor/versions`);
    expect(list.body.versions).toEqual([]);
  });
});

describe('seats after a table changes', () => {
  it('leaves everybody on their side of a table with end seats', async () => {
    const scene = await createScene(t, { households: [10] });
    const table = await addElement(scene, {
      type: 'rect',
      w: 240,
      h: 100,
      shapeParams: { ends: true },
    });
    expect(table.seatCount).toBe(10);
    await assign(
      scene,
      scene.households[0]!.guests.map((guestId, i) => ({ guestId, to: seatAt(table, i) })),
    );
    const sides = async (element: ElementDto) => {
      const angles = seatsOf(element).map((s) => s.angle);
      const now = await payload(scene);
      return Object.fromEntries(now.assignments.map((a) => [a.guestId, angles[a.seat!.seatIndex]]));
    };
    const before = await sides(table);
    const wider = await patch(scene, table, { w: 320 });
    // Two more side chairs, so that the end chairs stay end chairs.
    expect(wider.body.element.seatCount).toBe(12);
    expect(wider.body.assignments).toHaveLength(2);
    expect(await sides(wider.body.element)).toEqual(before);
    // Undoing the resize gives the same chairs back.
    const back = await patch(scene, wider.body.element, { w: 240, seatCount: 10 });
    const original = Object.fromEntries(
      scene.households[0]!.guests.map((id, i) => [id, `${table.id}:${i}`]),
    );
    expect(seats((await payload(scene)).assignments)).toEqual(original);

    // Without ends exactly the end chairs go, and they come back with the same people.
    const plain = await patch(scene, back.body.element, { shapeParams: { ends: false } });
    expect(plain.body.element.seatCount).toBe(8);
    expect(plain.body.assignments.map((a) => a.displacedFrom?.seatIndex).sort()).toEqual([8, 9]);
    await patch(scene, plain.body.element, { shapeParams: { ends: true } });
    expect(seats((await payload(scene)).assignments)).toEqual(original);
  });
});

describe('client ids', () => {
  it('creates once when a request is repeated, even at the limit', async () => {
    const scene = await createScene(t, { full: false });
    await addTables(scene, 4);
    const id = `${scene.eventId}-new`;
    const create = () =>
      scene.client.post<ElementResultDto>(`${scene.base}/floor/elements`, {
        id,
        type: 'round',
        x: 100,
        y: 900,
      });
    const replies = await Promise.all([create(), create(), create()]);
    expect(replies.map((r) => [r.status, r.body.element?.id])).toEqual(Array(3).fill([201, id]));
    expect((await payload(scene)).elements).toHaveLength(5);

    const stage = await addElement(scene, { type: 'stage' });
    const copyId = `${scene.eventId}-copy`;
    const duplicate = () =>
      scene.client.post<ElementResultDto>(`${elementPath(scene, stage.id)}/duplicate`, {
        id: copyId,
      });
    expect([(await duplicate()).body.element.id, (await duplicate()).body.element.id]).toEqual([
      copyId,
      copyId,
    ]);
    expect((await payload(scene)).elements).toHaveLength(7);

    const other = await createScene(t);
    const taken = await other.client.post(`${other.base}/floor/elements`, {
      id,
      type: 'stage',
      x: 0,
      y: 0,
    });
    expect([taken.status, errorCode(taken)]).toEqual([409, 'conflict']);
  });

  it('refuses text the database cannot store', async () => {
    const scene = await createScene(t);
    const reply = await scene.client.post(`${scene.base}/floor/elements`, {
      type: 'stage',
      x: 0,
      y: 0,
      text: 'a\u0000',
    });
    expect([reply.status, errorCode(reply)]).toEqual([400, 'validation_failed']);
  });
});

describe('poll cursor', () => {
  it('learns from every mutation which revision it was built on', async () => {
    const scene = await createScene(t, { households: [2] });
    const second = await partner(scene);
    const [a, b] = scene.households[0]!.guests as [string, string];
    let cursor = (await payload(scene)).plan.revision;
    const follows = (result: { revision: number; previousRevision: number }) => {
      expect([result.previousRevision, result.revision]).toEqual([cursor, cursor + 1]);
      cursor = result.revision;
    };
    const post = async <T>(path: string, body?: unknown) =>
      (await scene.client.post<T>(`${scene.base}${path}`, body)).body;

    const created = await post<ElementResultDto>('/floor/elements', {
      type: 'round',
      x: 500,
      y: 500,
    });
    follows(created);
    const table = created.element;
    const copy = await post<ElementResultDto>(`/floor/elements/${table.id}/duplicate`);
    follows(copy);
    const moved = await post<BulkMoveResultDto>('/floor/elements/bulk', {
      moves: [{ id: table.id, revision: table.revision, x: 600, y: 500 }],
    });
    follows(moved);
    const patched = (await patch(scene, moved.elements[0]!, { zIndex: 3 })).body;
    follows(patched);
    const gone = (
      await ifMatch<ElementResultDto>(
        scene.client,
        'DELETE',
        elementPath(scene, copy.element.id),
        copy.element.revision,
      )
    ).body;
    follows(gone);
    follows((await undoRemove(scene, gone.element)).body);
    const { plan } = await payload(scene);
    const resized = (
      await ifMatch<PlanResultDto>(
        scene.client,
        'PATCH',
        `${scene.base}/floor`,
        plan.settingsRevision,
        { widthCm: 2400 },
      )
    ).body;
    follows({ revision: resized.plan.revision, previousRevision: resized.previousRevision });
    follows((await assign(scene, [{ guestId: a, to: seatAt(table, 0) }])).body as SeatingResultDto);
    follows(await post('/seating/at-table', { elementId: table.id, guestId: b }));
    await t.db.eventResponse.create({
      data: {
        weddingId: scene.weddingId,
        eventId: scene.eventId,
        guestId: b,
        status: 'declined',
      },
    });
    follows(await post('/seating/release-declined'));
    const rule = await post<RuleResultDto>('/seating/rules', {
      type: 'apart',
      members: [{ guestId: a }, { guestId: b }],
    });
    follows(rule);
    const rulePath = `${scene.base}/seating/rules/${rule.rule.id}`;
    const changed = (
      await ifMatch<RuleResultDto>(scene.client, 'PATCH', rulePath, rule.rule.revision, {
        type: 'together',
        members: [{ guestId: a }, { guestId: b }],
      })
    ).body;
    follows(changed);
    follows(
      (await ifMatch<RuleResultDto>(scene.client, 'DELETE', rulePath, changed.rule.revision)).body,
    );
    const version = await saveVersion(scene);
    follows((await restoreVersion(scene, version.id)).body);

    // The partner's edit in between: the cursor must not jump over it.
    await addElement(scene, { type: 'column' }, second);
    const mine = await post<ElementResultDto>('/floor/elements', { type: 'stage', x: 0, y: 0 });
    expect(mine.previousRevision).toBe(cursor + 1);

    // Seats released on the way are not part of the result, so it does not follow either.
    cursor = mine.revision;
    await t.db.guest.update({ where: { id: a }, data: { deletedAt: new Date() } });
    const after = await post<ElementResultDto>('/floor/elements', { type: 'stage', x: 0, y: 0 });
    expect([after.previousRevision, after.revision]).toEqual([cursor + 1, cursor + 2]);
    expect((await changes(scene, cursor)).assignments).toEqual([
      { guestId: a, seat: null, displacedFrom: null },
    ]);
  });
});

describe('reads of a read-only wedding', () => {
  it('writes nothing and leaves removed guests out', async () => {
    const scene = await createScene(t, { households: [2] });
    const [a, b] = scene.households[0]!.guests as [string, string];
    const table = await addElement(scene);
    await assign(scene, [
      { guestId: a, to: seatAt(table, 0) },
      { guestId: b, to: seatAt(table, 1) },
    ]);
    const { revision } = (await payload(scene)).plan;
    await t.db.wedding.update({
      where: { id: scene.weddingId },
      data: { date: new Date('2020-01-01') },
    });
    await t.db.guest.update({ where: { id: b }, data: { deletedAt: new Date() } });

    const view = await payload(scene);
    expect(view.canWrite).toBe(false);
    expect(Object.keys(seats(view.assignments))).toEqual([a]);
    expect((await changes(scene, 0)).revision).toBe(revision);
    expect((await scene.client.get(`${scene.base}/seating/violations`)).status).toBe(200);
    const plan = await t.db.floorPlan.findUniqueOrThrow({ where: { eventId: scene.eventId } });
    const row = await t.db.seatAssignment.findFirstOrThrow({ where: { guestId: b } });
    expect([plan.revision, row.elementId]).toEqual([revision, table.id]);
  });
});

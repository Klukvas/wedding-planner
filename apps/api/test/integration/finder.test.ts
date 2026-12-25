import type { FinderInfoDto, FinderResultDto, FinderSettingsDto } from '@wp/core/contracts/finder';
import { addDays, todayIn } from '@wp/core/time';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FinderService } from '../../src/modules/finder/finder.service.js';
import { addElement, createScene, type Scene } from './floor-fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';
import { join, lapse, person, studio, studioWedding, weddingTeam } from './studio-fixtures.js';

let t: TestApp;
let scene: Scene;
let slug: string;
let tableId: string;
const today = todayIn('Europe/Kyiv', new Date());

const PEOPLE: [string, string][] = [
  ['Оксана', 'Щербак'],
  ['Євген', 'Мельник'],
  ['Łukasz', 'Wójcik'],
  ['Марія', 'Шевчук'],
  ['Марія', 'Шевченко'],
  ['Марія', 'Шевчик'],
  ['Марія', 'Шевців'],
  ['Дмитро', 'Відмовний'],
  ['Ганна', 'Несидяча'],
];

const visitor = (ip: string) => t.client({ ip });
const search = (q: string, ip = '203.0.113.10', target = slug) =>
  visitor(ip).post<FinderResultDto>(`/public/finder/${target}/search`, { q });

beforeAll(async () => {
  t = await startTestApp();
  scene = await createScene(t, { households: [PEOPLE.length] });
  const ids = scene.households[0]!.guests;
  for (const [i, [firstName, lastName]] of PEOPLE.entries()) {
    await t.db.guest.update({ where: { id: ids[i]! }, data: { firstName, lastName } });
  }
  const table = await addElement(scene, { tableLabel: '7' });
  await addElement(scene, { type: 'stage', x: 800, y: 200 });
  tableId = table.id;
  // The last guest has no seat, the one before declined.
  await t.db.seatAssignment.createMany({
    data: ids.slice(0, 8).map((guestId, seatIndex) => ({
      weddingId: scene.weddingId,
      eventId: scene.eventId,
      guestId,
      elementId: tableId,
      seatIndex,
    })),
  });
  await t.db.eventResponse.create({
    data: {
      weddingId: scene.weddingId,
      eventId: scene.eventId,
      guestId: ids[7]!,
      status: 'declined',
      source: 'guest',
    },
  });
  await t.db.event.update({ where: { id: scene.eventId }, data: { date: new Date(today) } });
  slug = (await t.db.wedding.findUniqueOrThrow({ where: { id: scene.weddingId } })).finderSlug;
});
afterAll(() => t.close());

describe('find your table', () => {
  it('answers with a first name, an initial, a table and a hall of tables only', async () => {
    const info = await visitor('203.0.113.9').get<FinderInfoDto>(`/public/finder/${slug}`);
    expect(info.body).toMatchObject({ state: 'open', partner1Name: 'Олена', opensOn: null });
    expect(info.headers.get('cache-control')).toBe('no-store');

    const reply = await search('Щербак');
    expect(reply.status).toBe(200);
    expect(reply.body.matches).toEqual([
      {
        firstName: 'Оксана',
        lastInitial: 'Щ',
        seats: [{ eventId: scene.eventId, tableId, tableLabel: '7' }],
      },
    ]);
    const [event] = reply.body.events;
    expect(event!.plan.tables).toHaveLength(1);
    expect(event!.plan.tables[0]!.shapes.map((s) => s.kind)).not.toContain('chair');
    const raw = JSON.stringify(reply.body);
    for (const hidden of ['Щербак', 'Мельник', 'Wójcik', 'Сцена']) {
      expect(raw).not.toContain(hidden);
    }
  });

  it.each([
    ['Shcherbak', 'Оксана'],
    ['Szczerbak', 'Оксана'],
    ['Щербка', 'Оксана'],
    ['Yevhen', 'Євген'],
    ['Jewhen', 'Євген'],
    ['lukasz wojcik', 'Łukasz'],
  ])('understands "%s"', async (query, firstName) => {
    const reply = await search(query);
    expect(reply.body.matches.map((m) => m.firstName)).toEqual([firstName]);
  });

  it('gives at most three, and no hint that there are more', async () => {
    const reply = await search('Марія');
    expect(reply.body.matches).toHaveLength(3);
    expect(Object.keys(reply.body)).toEqual(['matches', 'events']);
  });

  it('hides those who declined or have no seat, exactly like strangers', async () => {
    const answers = await Promise.all(['Відмовний', 'Несидяча', 'Невідомий'].map((q) => search(q)));
    for (const { status, body } of answers) {
      expect([status, body]).toEqual([200, { matches: [], events: [] }]);
    }
  });

  it('needs three letters', async () => {
    for (const q of ['', 'Ма', '  а б ', '123456']) {
      const reply = await search(q);
      expect([reply.status, errorCode(reply)]).toEqual([400, 'validation_failed']);
    }
  });

  it('draws the hall with its cut corners and annexes, without broken ones', async () => {
    const cut = { kind: 'cut', corner: 'ne', w: 300, h: 250 };
    const annex = { kind: 'annex', side: 'left', offset: 200, length: 400, depth: 150 };
    await t.db.floorPlan.update({
      where: { eventId: scene.eventId },
      data: {
        parts: [cut, { kind: 'cut', corner: 'ne', w: 400, h: 400 }, { kind: 'door' }, annex],
      },
    });
    try {
      const reply = await search('Щербак', '203.0.113.40');
      expect(reply.body.events[0]!.plan.parts).toEqual([cut, annex]);
    } finally {
      await t.db.floorPlan.update({ where: { eventId: scene.eventId }, data: { parts: [] } });
    }
  });

  it('answers about several events that are open at once', async () => {
    const second = await t.db.event.create({
      data: {
        weddingId: scene.weddingId,
        kind: 'second_day',
        date: new Date(addDays(today, 1)),
        startTime: '12:00',
      },
    });
    const guestId = scene.households[0]!.guests[0]!;
    await t.db.householdEventInvite.create({
      data: { householdId: scene.households[0]!.id, eventId: second.id },
    });
    const plan = await scene.client.request(
      'PUT',
      `/weddings/${scene.weddingId}/events/${second.id}/floor`,
      {},
    );
    expect(plan.status).toBe(200);
    const added = await scene.client.post<{ element: { id: string } }>(
      `/weddings/${scene.weddingId}/events/${second.id}/floor/elements`,
      { type: 'round', x: 300, y: 300, tableLabel: '2' },
    );
    await t.db.seatAssignment.create({
      data: {
        weddingId: scene.weddingId,
        eventId: second.id,
        guestId,
        elementId: added.body.element.id,
        seatIndex: 0,
      },
    });
    const reply = await search('Щербак');
    expect(reply.body.matches[0]!.seats.map((s) => s.tableLabel)).toEqual(['7', '2']);
    expect(reply.body.events.map((e) => e.kind)).toEqual(['banquet', 'second_day']);
    await t.db.event.delete({ where: { id: second.id } });
  });

  it('keeps the window in wedding time across the change to summer time', async () => {
    const service = t.app.get(FinderService);
    // Clocks in Kyiv go forward on 31 March 2030.
    await t.db.event.update({
      where: { id: scene.eventId },
      data: { date: new Date('2030-03-31') },
    });
    const at = async (instant: string) => {
      const { state } = await service.info(slug, new Date(instant));
      const found = await service.search(slug, 'Щербак', new Date(instant));
      return [state, found.matches.length];
    };
    // 30 March starts at 22:00Z the day before; 2 April ends at 21:00Z.
    expect(await at('2030-03-29T21:59:00Z')).toEqual(['not_yet', 0]);
    expect(await at('2030-03-29T22:00:00Z')).toEqual(['open', 1]);
    expect(await at('2030-04-02T20:59:00Z')).toEqual(['open', 1]);
    expect(await at('2030-04-02T21:00:00Z')).toEqual(['ended', 0]);
    expect((await service.info(slug, new Date('2030-01-01'))).opensOn).toBe('2030-03-30');
    await t.db.event.update({ where: { id: scene.eventId }, data: { date: new Date(today) } });
  });

  it('looks the same switched off as never there', async () => {
    const unknown = await visitor('203.0.113.11').get('/public/finder/AAAAAAAAAAAAAAAA');
    await t.db.wedding.update({ where: { id: scene.weddingId }, data: { finderEnabled: false } });
    const off = await visitor('203.0.113.11').get(`/public/finder/${slug}`);
    const searched = await search('Щербак');
    expect([unknown.status, off.status, searched.status]).toEqual([404, 404, 404]);
    expect(off.body).toEqual(unknown.body);
    await t.db.wedding.update({ where: { id: scene.weddingId }, data: { finderEnabled: true } });
  });

  it('limits an address that guesses, not one that finds', async () => {
    await t.redis.flushdb();
    for (let i = 0; i < 60; i += 1)
      expect((await search('Щербак', '203.0.113.20')).status).toBe(200);
    const misses = [];
    for (let i = 0; i < 41; i += 1) {
      misses.push((await search(`Zzzz${i}`, '203.0.113.21')).status);
    }
    expect(misses.slice(0, 40).every((s) => s === 200)).toBe(true);
    expect(misses[40]).toBe(429);
    expect((await search('Щербак', '203.0.113.20')).status).toBe(200);
  }, 30_000);

  const guessUntilRefused = async (ip: string) => {
    for (let i = 0; i < 40; i += 1) expect((await search(`Zzzz${i}`, ip)).status).toBe(200);
    expect((await search('Zzzzz', ip)).status).toBe(429);
  };

  it('counts guesses per address and wedding, so two addresses cannot shut the search', async () => {
    await t.redis.flushdb();
    await guessUntilRefused('198.51.100.1');
    await guessUntilRefused('198.51.100.2');
    expect((await search('Щерб', '198.51.100.3')).body.matches).toHaveLength(1);
    // The same address is still served on another wedding (here one that does not exist).
    expect((await search('Щербак', '198.51.100.1', 'no-such-wedding')).status).toBe(404);
  }, 60_000);

  it('asks for whole names, and refuses nobody, once many addresses keep guessing', async () => {
    await t.redis.flushdb();
    for (let i = 0; i < 600; i += 1) {
      const ip = `198.51.${Math.floor(i / 30)}.7`;
      expect((await search('Zzzzz', ip)).status).toBe(200);
    }
    const guest = (q: string) => search(q, '203.0.113.40');
    for (const query of ['Щерб', 'Щербка']) {
      const reply = await guest(query);
      expect([reply.status, reply.body.matches]).toEqual([200, []]);
    }
    expect((await guest('Щербак')).body.matches).toHaveLength(1);
    expect((await guest('Shcherbak')).body.matches).toHaveLength(1);
    await t.redis.flushdb();
  }, 60_000);

  it('draws what a guest walks by, without the words written on the plan', async () => {
    await addElement(scene, { type: 'bar', seatCount: 0, tableLabel: null, x: 300, y: 900 });
    await addElement(scene, {
      type: 'label',
      seatCount: 0,
      tableLabel: null,
      text: 'Вхід',
      x: 100,
      y: 500,
    });
    await addElement(scene, {
      type: 'label',
      seatCount: 0,
      tableLabel: null,
      text: 'Тут сидить свекруха',
      x: 500,
      y: 500,
    });
    const { plan } = (await search('Щербак', '203.0.113.77')).body.events[0]!;
    expect(plan.fixtures.map((f) => f.type).sort()).toEqual(['bar', 'entrance', 'stage']);
    expect(plan.fixtures.find((f) => f.type === 'entrance')).toMatchObject({ x: 100, y: 500 });
    expect(JSON.stringify(plan)).not.toMatch(/свекруха|Вхід/);
  });

  it('warns in the settings about table numbers that repeat or are missing', async () => {
    const settings = `/weddings/${scene.weddingId}/finder`;
    const read = async () => (await scene.client.get<FinderSettingsDto>(settings)).body;
    expect(await read()).toEqual({
      enabled: true,
      slug,
      daysBefore: 1,
      daysAfter: 2,
      tableWarnings: [],
    });

    await addElement(scene, { tableLabel: '7', x: 1200 });
    await addElement(scene, { tableLabel: null, x: 1600 });
    expect((await read()).tableWarnings).toEqual([
      { eventId: scene.eventId, duplicates: ['7'], unlabelled: 1 },
    ]);

    await t.db.wedding.update({ where: { id: scene.weddingId }, data: { finderEnabled: false } });
    expect(await read()).toMatchObject({ enabled: false, slug: null });
    await t.db.wedding.update({ where: { id: scene.weddingId }, data: { finderEnabled: true } });

    const stranger = await person(t, 'finder-stranger');
    expect((await stranger.client.get(settings)).status).toBe(404);
    const helper = await person(t, 'finder-helper');
    const couple = { client: scene.client, userId: scene.userId, email: '' };
    await t.db.user.update({ where: { id: scene.userId }, data: { emailVerifiedAt: new Date() } });
    await join(t, couple, weddingTeam(scene.weddingId), helper, {
      kind: 'helper',
      sections: ['guests'],
    });
    expect((await helper.client.get(settings)).status).toBe(403);
  });

  it('keeps working for a studio that stopped paying', async () => {
    const agency = await studio(t);
    const weddingId = await studioWedding(agency, { date: today });
    await lapse(t, agency.studioId);
    const wedding = await t.db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    const reply = await visitor('203.0.113.30').get<FinderInfoDto>(
      `/public/finder/${wedding.finderSlug}`,
    );
    expect(reply.status).toBe(200);
    expect(reply.body.brand.source).toBe('neutral');
  });
});

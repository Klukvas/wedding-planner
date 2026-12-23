import { randomUUID } from 'node:crypto';
import { eventSchema } from '@wp/core/contracts/events';
import {
  guestListSchema,
  householdSchema,
  type GuestListDto,
  type HouseholdDto,
} from '@wp/core/contracts/guests';
import { overviewSchema, weddingSettingsSchema } from '@wp/core/contracts/wedding';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GuestsService } from '../../src/modules/guests/guests.service.js';
import {
  addHousehold,
  couple,
  linkOf,
  nextIp,
  ok,
  openLink,
  wizardInput,
  type Fixture,
} from './fixtures.js';
import { errorCode, startTestApp, type Client, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'guests@example.test');
});
afterAll(() => t.close());

const list = async (query = '', client = f.client): Promise<GuestListDto> =>
  guestListSchema.parse(await ok(client.get(`${f.base}/guests${query}`)));

const household = (name: string, extra: object = {}) =>
  addHousehold(f, { guests: [{ firstName: name, lastName: 'Коваль' }], ...extra });

async function seat(guestId: string, eventId: string) {
  const plan = await t.db.floorPlan.upsert({
    where: { eventId },
    create: { weddingId: f.weddingId, eventId, widthCm: 2000, heightCm: 1000 },
    update: {},
  });
  const table = await t.db.floorElement.create({
    data: {
      weddingId: f.weddingId,
      planId: plan.id,
      type: 'round',
      x: 100,
      y: 100,
      w: 180,
      h: 180,
      seatCount: 8,
      tableLabel: '7',
    },
  });
  await t.db.seatAssignment.create({
    data: { weddingId: f.weddingId, eventId, guestId, elementId: table.id, seatIndex: 0 },
  });
  return plan;
}

describe('wedding wizard', () => {
  it('creates events in one call and suggests timezone and currency', async () => {
    const { timezone: _zone, currency: _currency, ...rest } = wizardInput;
    const g = await couple(t, 'wizard@example.test', { ...rest, city: 'Kraków' });
    const settings = weddingSettingsSchema.parse(await ok(g.client.get(`${g.base}/settings`)));
    expect(settings).toMatchObject({ timezone: 'Europe/Warsaw', currency: 'PLN' });
    const { events } = await ok(g.client.get<{ events: object[] }>(`${g.base}/events`));
    expect(events.map((e) => eventSchema.parse(e).date)).toEqual(Array(3).fill(wizardInput.date));

    const bad = await g.client.patch(`${g.base}/settings`, { locales: ['pl'] });
    expect(errorCode(bad)).toBe('validation_failed');
    const good = await ok(
      g.client.patch(`${g.base}/settings`, { locales: ['pl'], defaultLocale: 'pl' }),
    );
    expect(weddingSettingsSchema.parse(good).locales).toEqual(['pl']);
    const overview = overviewSchema.parse(await ok(g.client.get(`${g.base}/overview`)));
    expect(overview.daysLeft).toBeGreaterThan(0);
    expect(overview.checklist.find((c) => c.key === 'guests')!.done).toBe(false);
  });
});

describe('wedding date correction', () => {
  it('works on an archived wedding through its own route and moves the events of the day', async () => {
    const g = await couple(t, 'date@example.test');
    await t.db.event.update({
      where: { id: g.events.afterparty },
      data: { date: new Date('2030-06-16') },
    });
    const past = await g.client.patch(`${g.base}/settings`, { date: '2020-01-01' });
    expect(errorCode(past)).toBe('validation_failed');

    await t.db.wedding.update({
      where: { id: g.weddingId },
      data: { date: new Date('2020-06-15') },
    });
    await t.db.event.updateMany({
      where: { id: { in: [g.events.ceremony, g.events.banquet] } },
      data: { date: new Date('2020-06-15') },
    });
    const locked = await g.client.patch(`${g.base}/settings`, { date: '2031-07-01' });
    expect(errorCode(locked)).toBe('read_only');
    const extra = await g.client.patch(`${g.base}/date`, { date: '2031-07-01', city: 'x' });
    expect(errorCode(extra)).toBe('validation_failed');

    const fixed = await ok(g.client.patch(`${g.base}/date`, { date: '2031-07-01' }));
    expect(weddingSettingsSchema.parse(fixed).date).toBe('2031-07-01');
    const { events } = await ok(
      g.client.get<{ events: { id: string; date: string }[] }>(`${g.base}/events`),
    );
    expect(Object.fromEntries(events.map((e) => [e.id, e.date]))).toEqual({
      [g.events.ceremony]: '2031-07-01',
      [g.events.banquet]: '2031-07-01',
      [g.events.afterparty]: '2030-06-16',
    });
  });
});

describe('households and guests', () => {
  it('creates, searches, filters and tags', async () => {
    const one = await household('Віслава', { phone: '067 111 22 33', note: 'тітка' });
    expect(one).toMatchObject({ name: 'Віслава Коваль', phoneE164: '+380671112233' });
    expect(one.eventIds).toHaveLength(3);
    const two = await household('Зенон', { eventIds: [f.events.banquet] });

    await ok(
      f.client.post(`${f.base}/guests/bulk`, {
        action: 'tags',
        householdIds: [two.id],
        add: ['колеги'],
      }),
    );
    expect((await list('?tag=%D0%BA%D0%BE%D0%BB%D0%B5%D0%B3%D0%B8')).matched).toBe(1);
    expect((await list(`?status=not_invited&eventId=${f.events.ceremony}`)).matched).toBe(1);
    const found = await list(`?search=${encodeURIComponent('вісла')}`);
    expect(found.households.map((h) => h.id)).toEqual([one.id]);
    expect(found.totals.households).toBeGreaterThanOrEqual(2);

    await ok(
      f.client.post(`${f.base}/guests/bulk`, {
        action: 'invite',
        guestIds: [two.guests[0]!.id],
        eventIds: [f.events.ceremony],
      }),
    );
    expect((await list(`?status=not_invited&eventId=${f.events.ceremony}`)).matched).toBe(0);

    const stale = await f.client.patch(`${f.base}/households/${one.id}`, {
      note: 'x',
      version: 99,
    });
    expect(errorCode(stale)).toBe('stale_version');
    const { version } = await ok(
      f.client.get<{ version: number }>(`${f.base}/households/${one.id}`),
    );
    const badPhone = await f.client.patch(`${f.base}/households/${one.id}`, {
      phone: '12',
      version,
    });
    expect(errorCode(badPhone)).toBe('validation_failed');
  });

  it('soft deletes and restores', async () => {
    const h = await household('Кирило');
    const guestId = h.guests[0]!.id;
    await ok(f.client.request('DELETE', `${f.base}/guests/${guestId}`), 204);
    expect((await list('?search=Кирило')).matched).toBe(0);
    const deleted = await list('?deleted=true');
    expect(deleted.households.flatMap((x) => x.guests.map((g) => g.id))).toContain(guestId);
    const restored = householdSchema.parse(
      await ok(f.client.post(`${f.base}/guests/${guestId}/restore`)),
    );
    expect(restored.deletedAt).toBeNull();

    await ok(f.client.request('DELETE', `${f.base}/households/${h.id}`), 204);
    await ok(f.client.post(`${f.base}/households/${h.id}/restore`));
    expect((await list('?search=Кирило')).matched).toBe(1);
  });

  it('asks before deleting a seated guest and then frees the seat', async () => {
    const h = await household('Лука');
    const guestId = h.guests[0]!.id;
    const plan = await seat(guestId, f.events.banquet);
    const listed = await list('?search=Лука');
    expect(listed.households[0]!.guests[0]!.seats).toEqual([
      { eventId: f.events.banquet, tableLabel: '7' },
    ]);

    const refused = await f.client.request('DELETE', `${f.base}/guests/${guestId}`);
    expect([refused.status, errorCode(refused)]).toEqual([409, 'confirmation_required']);
    const uninvite = await f.client.post(`${f.base}/guests/bulk`, {
      action: 'uninvite',
      householdIds: [h.id],
      eventIds: [f.events.banquet],
    });
    expect(errorCode(uninvite)).toBe('confirmation_required');

    await ok(f.client.request('DELETE', `${f.base}/guests/${guestId}?confirm=true`), 204);
    const row = await t.db.seatAssignment.findFirstOrThrow({ where: { guestId } });
    expect(row).toMatchObject({ elementId: null, seatIndex: null });
    expect(row.revision).toBe(plan.revision + 1);
  });

  it('moves a guest with the answers, through the shared service only', async () => {
    const source = await addHousehold(f, {
      guests: [{ firstName: 'Мирон' }, { firstName: 'Нона' }],
    });
    const target = await household('Орест');
    const guestId = source.guests[1]!.id;
    await t.db.eventResponse.create({
      data: {
        weddingId: f.weddingId,
        eventId: f.events.banquet,
        guestId,
        status: 'attending',
      },
    });
    const service = t.app.get(GuestsService);
    await t.db.$transaction((tx) => service.moveGuest(tx, f.weddingId, guestId, target.id));
    const moved = householdSchema.parse(
      await ok(f.client.get(`${f.base}/households/${target.id}`)),
    );
    expect(moved.guests.map((g) => g.firstName)).toEqual(['Орест', 'Нона']);
    expect(moved.guests[1]!.responses[0]!.status).toBe('attending');
    expect(moved.version).toBeGreaterThan(target.version);
    await expect(
      t.db.$transaction((tx) => service.moveGuest(tx, 'foreign', guestId, source.id)),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('lists 500 guests with counters well within two seconds', async () => {
    const g = await couple(t, 'large@example.test');
    const households = Array.from({ length: 125 }, (_, i) => ({
      id: `big-${i}`,
      publicId: `big-p-${i}`,
      weddingId: g.weddingId,
      name: `Родина ${i}`,
    }));
    await t.db.household.createMany({ data: households });
    await t.db.guest.createMany({
      data: households.flatMap((h) =>
        Array.from({ length: 4 }, (_, i) => ({
          weddingId: g.weddingId,
          householdId: h.id,
          firstName: `Гість ${i}`,
        })),
      ),
    });
    await t.db.householdEventInvite.createMany({
      data: households.map((h) => ({ householdId: h.id, eventId: g.events.banquet })),
    });
    const started = Date.now();
    const reply = guestListSchema.parse(await ok(g.client.get(`${g.base}/guests`)));
    expect(reply.totals.guests).toBe(500);
    expect(reply.counters.find((c) => c.eventId === g.events.banquet)!.invited).toBe(500);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('events', () => {
  it('asks before an event takes answers or seats with it', async () => {
    const g = await couple(t, 'events@example.test');
    const h = await addHousehold(g, { guests: [{ firstName: 'Петро' }] });
    const eventId = g.events.banquet;
    await ok(
      g.client.request('PUT', `${g.base}/households/${h.id}/responses`, {
        householdVersion: h.version,
        guests: [{ guestId: h.guests[0]!.id, responses: [{ eventId, status: 'attending' }] }],
      }),
    );
    const refused = await g.client.request<{ error: { details: object } }>(
      'DELETE',
      `${g.base}/events/${eventId}`,
    );
    expect(errorCode(refused)).toBe('confirmation_required');
    expect(refused.body.error.details).toEqual({
      answers: 1,
      seats: 0,
      households: 1,
      floorPlan: false,
    });
    await ok(g.client.request('DELETE', `${g.base}/events/${eventId}?confirm=true`), 204);
    await ok(g.client.request('DELETE', `${g.base}/events/${g.events.ceremony}`), 204);

    const added = eventSchema.parse(
      await ok(
        g.client.post(`${g.base}/events`, {
          kind: 'second_day',
          startTime: '12:00',
          title: { uk: 'Бранч' },
          inviteAll: true,
        }),
        201,
      ),
    );
    expect(added.invitedHouseholds).toBe(1);
    const reordered = await ok(
      g.client.request<{ events: { id: string }[] }>('PUT', `${g.base}/events/order`, {
        eventIds: [added.id, g.events.afterparty],
      }),
    );
    expect(reordered.events.map((e) => e.id)).toEqual([added.id, g.events.afterparty]);
  });
});

describe('menu', () => {
  it('edits a dish and asks before removing a chosen one', async () => {
    const g = await couple(t, 'menu@example.test');
    const h = await addHousehold(g, { guests: [{ firstName: 'Ада' }] });
    const eventId = g.events.banquet;
    const patched = await ok(g.client.patch(`${g.base}/events/${eventId}`, { address: 'вул. 1' }));
    expect(eventSchema.parse(patched).address).toBe('вул. 1');

    const menu = `${g.base}/events/${eventId}/menu`;
    const dish = await ok(g.client.post<{ id: string }>(menu, { label: { uk: 'Качка' } }), 201);
    await ok(g.client.patch(`${menu}/${dish.id}`, { label: { uk: 'Качка з грушею' } }));
    await ok(
      g.client.request('PUT', `${g.base}/households/${h.id}/responses`, {
        householdVersion: h.version,
        guests: [
          {
            guestId: h.guests[0]!.id,
            responses: [{ eventId, status: 'attending', menuOptionId: dish.id }],
          },
        ],
      }),
    );
    const refused = await g.client.request('DELETE', `${menu}/${dish.id}`);
    expect(errorCode(refused)).toBe('confirmation_required');
    await ok(g.client.request('DELETE', `${menu}/${dish.id}?confirm=true`), 204);
  });
});

describe('access', () => {
  async function member(email: string, sections: string[]): Promise<Client> {
    const client = t.client({ ip: nextIp() });
    const userId = await client.register(email);
    await t.db.weddingMember.create({
      data: { weddingId: f.weddingId, userId, role: 'helper', sections },
    });
    return client;
  }

  it('gives a helper with guests everything but deletion and dietary data', async () => {
    const helper = await member('helper-guests@example.test', ['guests']);
    const h = await household('Роман');
    const listed = await list('', helper);
    expect(listed.households.every((x) => x.guests.every((g) => g.hasDietary === null))).toBe(true);
    await ok(
      f.client.request('PUT', `${f.base}/guests/${h.guests[0]!.id}/dietary`, {
        text: 'горіхи',
        consentAttested: true,
      }),
      204,
    );
    // Neither the feed nor the overview may hint that a note exists.
    for (const path of ['feed', 'overview']) {
      expect(JSON.stringify(await ok(helper.get(`${f.base}/${path}`)))).not.toContain('dietary');
    }
    expect(JSON.stringify(await ok(f.client.get(`${f.base}/feed`)))).toContain('dietary');
    expect(
      (await helper.post(`${f.base}/households`, { guests: [{ firstName: 'С' }] })).status,
    ).toBe(201);
    const forbidden = [
      await helper.request('DELETE', `${f.base}/guests/${h.guests[0]!.id}`),
      await helper.post(`${f.base}/guests/bulk`, { action: 'delete', householdIds: [h.id] }),
      await helper.get(`${f.base}/dietary`),
      await helper.post(`${f.base}/households/${h.id}/invite-link`),
      await helper.post(`${f.base}/events`, { kind: 'other', startTime: '10:00' }),
      await helper.patch(`${f.base}/settings`, { city: 'Київ' }),
    ];
    expect(forbidden.map(errorCode)).toEqual(Array(6).fill('forbidden'));
  });

  it('keeps guests from a helper without them', async () => {
    const helper = await member('helper-none@example.test', ['seating']);
    const h = await household('Тиміш');
    const forbidden = [
      await helper.get(`${f.base}/guests`),
      await helper.get(`${f.base}/households/${h.id}`),
      await helper.get(`${f.base}/feed`),
      await helper.get(`${f.base}/invite-links`),
      await helper.post(`${f.base}/guests/import/preview`, { text: 'Х' }),
    ];
    expect(forbidden.map(errorCode)).toEqual(Array(5).fill('forbidden'));
    const overview = overviewSchema.parse(await ok(helper.get(`${f.base}/overview`)));
    expect(overview.latest).toEqual([]);
  });

  it('lets a subscribed studio work and a stranger see nothing', async () => {
    const studio = t.client({ ip: nextIp() });
    await studio.register('studio@example.test');
    const { id: studioId } = await ok(
      studio.post<{ id: string }>('/studios', { name: 'S', isVenue: false }),
      201,
    );
    await t.db.studioSubscription.create({
      data: {
        studioId,
        planKey: 'studio_start',
        interval: 'month',
        currency: 'USD',
        status: 'active',
        provider: 'fake',
        providerSubscriptionId: 'sub_guests',
        currentPeriodEnd: new Date(Date.now() + 86_400_000),
      },
    });
    await t.db.weddingStudioLink.create({ data: { weddingId: f.weddingId, studioId } });
    expect((await list('', studio)).totals.guests).toBeGreaterThan(0);
    expect(
      (await studio.post(`${f.base}/households`, { guests: [{ firstName: 'У' }] })).status,
    ).toBe(201);

    const h = await household('Фаїна');
    const stranger = await couple(t, 'stranger@example.test');
    const hidden = [
      await stranger.client.get(`${f.base}/guests`),
      await stranger.client.get(`${f.base}/households/${h.id}`),
      // Own wedding in the path, someone else's records in it.
      await stranger.client.get(`${stranger.base}/households/${h.id}`),
      await stranger.client.patch(`${stranger.base}/guests/${h.guests[0]!.id}`, {
        firstName: 'x',
        householdVersion: 0,
      }),
      await stranger.client.patch(`${stranger.base}/events/${f.events.banquet}`, {
        startTime: '10:00',
      }),
      await stranger.client.post(`${stranger.base}/households`, {
        eventIds: [f.events.banquet],
        guests: [{ firstName: 'x' }],
      }),
    ];
    expect(hidden.map(errorCode)).toEqual(Array(6).fill('not_found'));

    const guest = await openLink(t, await linkOf(f, h.id));
    expect((await guest.client.get(`${f.base}/guests`)).status).toBe(401);
  });
});

describe('a cabinet form filled before the family answered', () => {
  it('is refused with the current state instead of undoing the answer', async () => {
    const f = await couple(t, 'stale@example.test');
    const seen = await addHousehold(f, { name: 'Дячки', guests: [{ firstName: 'Юрко' }] });
    const guestId = seen.guests[0]!.id;
    const guest = await openLink(t, await linkOf(f, seen.id));
    const view = await guest.view();
    await ok(
      guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
        householdPublicId: view.householdPublicId,
        householdVersion: view.householdVersion,
        idempotencyKey: randomUUID(),
        locale: 'uk',
        guests: [
          {
            guestId,
            needsTransfer: true,
            responses: [{ eventId: f.events.banquet, status: 'attending' }],
          },
        ],
      }),
    );

    const patchGuest = (body: object) => f.client.patch(`${f.base}/guests/${guestId}`, body);
    const patchHousehold = (body: object) =>
      f.client.patch(`${f.base}/households/${seen.id}`, body);
    for (const reply of [
      await patchGuest({ needsTransfer: false, householdVersion: seen.version }),
      await patchHousehold({ note: 'x', version: seen.version }),
    ]) {
      expect([reply.status, errorCode(reply)]).toEqual([409, 'stale_version']);
      const { household } = (reply.body as { error: { details: { household: HouseholdDto } } })
        .error.details;
      expect(householdSchema.parse(household).guests[0]).toMatchObject({ needsTransfer: true });
    }
    // The version cannot be left out.
    for (const reply of [
      await patchGuest({ lastName: 'Д' }),
      await patchHousehold({ note: 'x' }),
    ]) {
      expect(errorCode(reply)).toBe('validation_failed');
    }

    const current = await ok(f.client.get<HouseholdDto>(`${f.base}/households/${seen.id}`));
    await ok(patchGuest({ lastName: 'Дячко', householdVersion: current.version }));
    await ok(patchHousehold({ note: 'x', version: current.version + 1 }));
  });
});

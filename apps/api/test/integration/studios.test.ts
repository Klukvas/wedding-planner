import type { StudioDashboardDto, StudioDto } from '@wp/core/contracts/studio';
import type { FloorPayloadDto } from '@wp/core/contracts/floor';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ok } from './fixtures.js';
import { errorCode, startTestApp, weddingInput, type TestApp } from './harness.js';
import { reviewed } from './timeline-fixtures.js';
import {
  join,
  lapse,
  person,
  studio,
  studioWedding,
  weddingTeam,
  type Studio,
} from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());
afterEach(() => {
  vi.useRealTimers();
});

const list = (s: Studio, query = '') =>
  ok(s.client.get<StudioDashboardDto>(`${s.base}/weddings${query}`));

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function exportOf(s: Studio, query = ''): Promise<string> {
  const response = await fetch(`${t.url}/api/v1${s.base}/weddings/export${query}`, {
    headers: { cookie: [...s.client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-disposition')).toContain('attachment');
  // Read as bytes: text() would swallow the byte order mark.
  return Buffer.from(await response.arrayBuffer()).toString('utf8');
}

/** Households and guests straight into the database: the dashboard only counts them. */
async function addCounts(
  weddingId: string,
  households: { sent?: boolean; answered?: boolean; guests?: number }[],
): Promise<void> {
  const event = await t.db.event.create({
    data: { weddingId, kind: 'banquet', date: new Date(day(100)), startTime: '16:00' },
  });
  for (const [i, spec] of households.entries()) {
    const household = await t.db.household.create({
      data: {
        weddingId,
        publicId: `${weddingId}-${i}`,
        name: `H${i}`,
        sentAt: spec.sent ? new Date() : null,
        respondedAt: spec.answered ? new Date() : null,
        eventInvites: { create: { eventId: event.id } },
      },
    });
    for (let g = 0; g < (spec.guests ?? 1); g += 1) {
      const guest = await t.db.guest.create({
        data: { weddingId, householdId: household.id, firstName: `G${g}`, position: g },
      });
      if (spec.answered) {
        await t.db.eventResponse.create({
          data: { weddingId, eventId: event.id, guestId: guest.id, status: 'attending' },
        });
      }
    }
  }
}

describe('the studio dashboard', () => {
  it('counts answers, unseated and unsent, and points at what needs attention', async () => {
    const s = await studio(t);
    const busy = await studioWedding(s, { partner1Name: 'Анна', date: day(30) });
    await studioWedding(s, { partner1Name: 'Віра', date: day(300), city: 'Одеса' });
    const old = await studioWedding(s, { partner1Name: 'Ганна', date: day(400) });
    await t.db.wedding.update({ where: { id: old }, data: { date: new Date(day(-90)) } });
    await t.db.wedding.update({ where: { id: busy }, data: { rsvpDeadline: new Date(day(5)) } });
    await addCounts(busy, [{ sent: true, answered: true, guests: 2 }, {}, {}]);

    const all = await list(s, '?status=all');
    expect(all.counts).toEqual({ all: 3, active: 2, archived: 1, read_only: 0 });
    expect(all.items.map((w) => w.partner1Name)).toEqual(['Анна', 'Віра', 'Ганна']);
    expect(all.items[0]).toMatchObject({
      households: 3,
      respondedHouseholds: 1,
      answeredPercent: 33,
      guests: 4,
      unseated: 2,
      notSent: 2,
      hasCouple: false,
      attention: ['deadline_near', 'many_unanswered'],
    });
    expect(all.attention.map((w) => w.id)).toEqual([busy]);

    expect((await list(s)).total).toBe(2);
    expect((await list(s, '?status=archived')).items.map((w) => w.id)).toEqual([old]);
    expect((await list(s, `?q=${encodeURIComponent('одес')}`)).items).toHaveLength(1);
    expect((await list(s, '?attention=true')).items).toHaveLength(1);
    const paged = await list(s, '?sort=name&dir=desc&pageSize=1&page=2&status=all');
    expect([paged.total, paged.items[0]!.partner1Name]).toEqual([3, 'Віра']);
  });

  it('stays quick with two hundred weddings', async () => {
    const s = await studio(t);
    const ids = Array.from({ length: 200 }, (_, i) => `bulk${i}`);
    await t.db.wedding.createMany({
      data: ids.map((id, i) => ({
        id,
        publicId: `${id}-p`,
        finderSlug: `${id}-f`,
        partner1Name: `P${i}`,
        partner2Name: 'Q',
        date: new Date(day(i + 1)),
        city: 'Київ',
        timezone: 'Europe/Kyiv',
        currency: 'UAH' as const,
        locales: ['uk' as const],
        defaultLocale: 'uk' as const,
      })),
    });
    await t.db.weddingStudioLink.createMany({
      data: ids.map((weddingId) => ({ weddingId, studioId: s.studioId })),
    });
    await t.db.household.createMany({
      data: ids.flatMap((weddingId) =>
        [0, 1, 2].map((n) => ({
          weddingId,
          publicId: `${weddingId}-h${n}`,
          name: 'H',
        })),
      ),
    });
    const started = performance.now();
    const page = await list(s, '?pageSize=100');
    expect(performance.now() - started).toBeLessThan(1500);
    expect([page.total, page.items.length]).toEqual([200, 100]);
  });

  it('exports the list, or the ticked rows, without live formulas', async () => {
    const s = await studio(t);
    const risky = await studioWedding(s, { partner1Name: '=HYPERLINK("x")' });
    await studioWedding(s, { partner1Name: 'Юля' });
    const all = await exportOf(s);
    expect(all.startsWith('\ufeff')).toBe(true);
    expect(all.trim().split('\r\n')).toHaveLength(3);
    expect(all).toContain(`"'=HYPERLINK(""x"")`);
    const one = await exportOf(s, `?ids=${risky}`);
    expect(one.trim().split('\r\n')).toHaveLength(2);
    expect(one).not.toContain('Юля');
  });

  it('shows a lapsed studio its weddings as read-only', async () => {
    // Role links close after the event; the wedding is in 2030.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2029-06-15T12:00:00Z') });
    const s = await studio(t);
    const id = await studioWedding(s, { events: [{ kind: 'banquet', startTime: '16:00' }] });
    const path = `/weddings/${id}/timeline/contacts`;
    const contact = {
      requestId: crypto.randomUUID(),
      source: 'manual',
      name: 'Studio',
      role: 'host',
    };
    const created = await ok(s.client.post<{ id: string }>(path, contact), 201);
    const shares = '/weddings/' + id + '/timeline/shares';
    const draft = { role: 'host', label: 'Host', blocks: ['contacts'], contactIds: [created.id] };
    const link = await ok(
      s.client.post<{ id: string }>(shares, await reviewed(s.client, shares, draft)),
      201,
    );
    await lapse(t, s.studioId);
    expect(await ok(s.client.get(path))).toMatchObject({
      canWrite: false,
      contacts: [{ name: 'Studio' }],
    });
    const repeat = await s.client.post(path, contact);
    expect([repeat.status, errorCode(repeat)]).toEqual([403, 'read_only']);
    const removal = await s.client.request(
      'DELETE',
      path + '/' + created.id + '?version=0&confirmActiveShare=true',
    );
    expect([removal.status, errorCode(removal)]).toEqual([403, 'read_only']);
    await ok(s.client.request('DELETE', shares + '/' + link.id), 204);
    const page = await list(s);
    expect(page.items.map((w) => w.status)).toEqual(['read_only']);
    expect(page.counts.read_only).toBe(1);
    expect(errorCode(await s.client.post(`${s.base}/weddings`, weddingInput))).toBe('read_only');
  });
});

describe('putting weddings away', () => {
  type Person = Pick<Studio, 'client'>;
  const archive = (who: Person, s: Studio, ids: string[], archived = true) =>
    who.client.post<{ changed: number }>(`${s.base}/weddings/archive`, { ids, archived });

  it('moves them to the archive of the studio and back, several at once', async () => {
    const s = await studio(t);
    const [a, b] = [await studioWedding(s), await studioWedding(s)];
    await studioWedding(s);
    const member = await person(t, 'staff');
    await join(t, s, `${s.base}/team/invites`, member);

    expect(await ok(archive(member, s, [a, b]))).toEqual({ changed: 2 });
    const away = await list(s, '?status=archived');
    expect(away.items.map((w) => [w.id, w.status, w.archivedByStudio]).sort()).toEqual(
      [a, b].sort().map((id) => [id, 'archived', true]),
    );
    expect(away.counts).toEqual({ all: 3, active: 1, archived: 2, read_only: 0 });
    expect((await list(s)).total).toBe(1);
    expect((await exportOf(s, `?ids=${a}`)).split('\r\n')[1]).toContain('В архіві');

    expect(await ok(archive(s, s, [a], false))).toEqual({ changed: 1 });
    expect((await list(s)).total).toBe(2);
    // Asking again for what already holds changes nothing.
    expect(await ok(archive(s, s, [a], false))).toEqual({ changed: 0 });
  });

  it('is only filing: the place in the plan, the limit and the access stay', async () => {
    const s = await studio(t, 'studio_start');
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) ids.push(await studioWedding(s));
    await ok(archive(s, s, ids.slice(0, 3)));
    expect((await ok(s.client.get<StudioDto>(s.base))).usage.activeWeddings).toBe(10);
    expect(errorCode(await s.client.post(`${s.base}/weddings`, weddingInput))).toBe(
      'plan_limit_reached',
    );
    const edited = await s.client.patch(`/weddings/${ids[0]}/settings`, { city: 'Одеса' });
    expect(edited.status).toBe(200);
  });

  it('counts and logs a change once when asked for it in parallel', async () => {
    const s = await studio(t);
    const ids = [await studioWedding(s), await studioWedding(s)];
    for (const archived of [true, false]) {
      const replies = await Promise.all([1, 2, 3, 4].map(() => ok(archive(s, s, ids, archived))));
      expect(replies.map((r) => r.changed).sort()).toEqual([0, 0, 0, 2]);
    }
    const logged = await t.db.activityLog.count({
      where: { studioId: s.studioId, action: { startsWith: 'studio.weddings_' } },
    });
    expect(logged).toBe(2);
  });

  it('cannot bring back a wedding that its date has archived', async () => {
    const s = await studio(t);
    const [old, fresh] = [await studioWedding(s), await studioWedding(s)];
    await ok(archive(s, s, [old, fresh]));
    await t.db.wedding.update({ where: { id: old }, data: { date: new Date(day(-90)) } });
    expect(await ok(archive(s, s, [old, fresh], false))).toEqual({ changed: 1 });
    const away = await list(s, '?status=archived');
    expect(away.items.map((w) => [w.id, w.archivedByStudio])).toEqual([[old, false]]);
  });

  it('touches only the studio’s own weddings, and only while it may work', async () => {
    const s = await studio(t);
    const other = await studio(t);
    const mine = await studioWedding(s);
    const theirs = await studioWedding(other);
    expect(errorCode(await archive(s, s, [mine, theirs]))).toBe('not_found');
    expect((await list(s, '?status=archived')).total).toBe(0);
    expect(errorCode(await archive(other, s, [mine]))).toBe('not_found');
    expect(errorCode(await archive(s, s, []))).toBe('validation_failed');
    await lapse(t, s.studioId);
    expect(errorCode(await archive(s, s, [mine]))).toBe('read_only');
  });
});

describe('new weddings of a studio', () => {
  it('stops at the plan limit, also when created in parallel', async () => {
    const s = await studio(t, 'studio_start');
    for (let i = 0; i < 8; i += 1) await studioWedding(s);
    const replies = await Promise.all(
      [1, 2, 3, 4, 5].map(() => s.client.post(`${s.base}/weddings`, weddingInput)),
    );
    expect(replies.filter((r) => r.status === 201)).toHaveLength(2);
    expect(new Set(replies.filter((r) => r.status !== 201).map((r) => errorCode(r)))).toEqual(
      new Set(['plan_limit_reached']),
    );
    const info = await ok(s.client.get<StudioDto>(s.base));
    expect(info).toMatchObject({
      plan: { key: 'studio_start', maxActiveWeddings: 10, teamSize: 1, hallTemplates: false },
      usage: { activeWeddings: 10, members: 1 },
    });
    // A duplicate is a new wedding and takes a place like any other.
    const [first] = (await list(s)).items;
    const copy = await s.client.post(`${s.base}/weddings/${first!.id}/duplicate`, {
      partner1Name: 'A',
      partner2Name: 'B',
      date: '2031-01-01',
    });
    expect(errorCode(copy)).toBe('plan_limit_reached');
  });

  it('duplicates the settings and leaves the people behind', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2029-06-15T12:00:00Z') });
    const s = await studio(t);
    const source = await studioWedding(s, {
      date: '2030-06-15',
      events: [
        { kind: 'ceremony', startTime: '14:00', date: '2030-06-14' },
        { kind: 'banquet', startTime: '16:00' },
      ],
    });
    const events = await t.db.event.findMany({ where: { weddingId: source } });
    const banquet = events.find((e) => e.kind === 'banquet')!;
    const base = `/weddings/${source}`;
    const contact = await ok(
      s.client.post<{ id: string }>(`${base}/timeline/contacts`, {
        requestId: crypto.randomUUID(),
        source: 'manual',
        role: 'host',
        name: 'Host',
      }),
      201,
    );
    await ok(
      s.client.post(`${base}/timeline/items`, {
        eventId: banquet.id,
        startTime: '16:00',
        title: 'Welcome',
        responsibleContactId: contact.id,
      }),
      201,
    );
    await ok(
      s.client.post(
        `${base}/timeline/shares`,
        await reviewed(s.client, `${base}/timeline/shares`, {
          label: 'Host',
          role: 'host',
          blocks: ['contacts'],
          contactIds: [contact.id],
        }),
      ),
      201,
    );
    await ok(s.client.request('PUT', `${base}/events/${banquet.id}/floor`, { widthCm: 2000 }));
    await ok(
      s.client.post(`${base}/events/${banquet.id}/floor/elements`, {
        type: 'round',
        x: 500,
        y: 500,
      }),
      201,
    );
    await t.db.menuOption.create({
      data: {
        weddingId: source,
        eventId: banquet.id,
        label: { uk: 'Риба' },
        kind: 'fish',
      },
    });
    await ok(s.client.post(`${base}/households`, { name: 'H', guests: [{ firstName: 'G' }] }), 201);

    const copy = await ok(
      s.client.post<{ id: string }>(`${s.base}/weddings/${source}/duplicate`, {
        partner1Name: 'Леся',
        partner2Name: 'Іван',
        date: '2031-07-20',
      }),
      201,
    );
    const copied = await t.db.event.findMany({
      where: { weddingId: copy.id },
      orderBy: { date: 'asc' },
      include: { menuOptions: true, floorPlan: { include: { elements: true } } },
    });
    expect(copied.map((e) => e.date.toISOString().slice(0, 10))).toEqual([
      '2031-07-19',
      '2031-07-20',
    ]);
    expect(copied[1]!.menuOptions).toHaveLength(1);
    expect(copied[1]!.floorPlan).toMatchObject({ widthCm: 2000 });
    expect(copied[1]!.floorPlan!.elements).toHaveLength(1);
    expect(await t.db.household.count({ where: { weddingId: copy.id } })).toBe(0);
    expect(await t.db.dayContact.count({ where: { weddingId: copy.id } })).toBe(0);
    expect(await t.db.timelineShare.count({ where: { weddingId: copy.id } })).toBe(0);
    expect(
      await t.db.timelineShareContact.count({ where: { share: { weddingId: copy.id } } }),
    ).toBe(0);
    expect(await t.db.timelineItem.count({ where: { weddingId: copy.id } })).toBe(0);

    const stranger = await studio(t);
    const foreign = await stranger.client.post(`${stranger.base}/weddings/${source}/duplicate`, {
      partner1Name: 'A',
      partner2Name: 'B',
      date: '2031-01-01',
    });
    expect(foreign.status).toBe(404);
  });

  it('copies no free text, and the address only for a venue', async () => {
    const s = await studio(t);
    const source = await studioWedding(s, { events: [{ kind: 'banquet', startTime: '16:00' }] });
    await t.db.event.updateMany({
      where: { weddingId: source },
      data: {
        description: { uk: 'Подзвоніть тітці: +380671112233' },
        venueName: 'Садиба',
        address: 'вул. Садова, 1',
        mapUrl: 'https://maps.example.test/1',
        latitude: 50.45,
        longitude: 30.52,
      },
    });
    const copyEvent = async () => {
      const copy = await ok(
        s.client.post<{ id: string }>(`${s.base}/weddings/${source}/duplicate`, {
          partner1Name: 'A',
          partner2Name: 'B',
          date: '2031-07-20',
        }),
        201,
      );
      return t.db.event.findFirstOrThrow({ where: { weddingId: copy.id } });
    };
    expect(await copyEvent()).toMatchObject({
      description: null,
      venueName: null,
      address: null,
      mapUrl: null,
      latitude: null,
      longitude: null,
    });
    await t.db.studio.update({ where: { id: s.studioId }, data: { isVenue: true } });
    expect(await copyEvent()).toMatchObject({
      description: null,
      venueName: 'Садиба',
      address: 'вул. Садова, 1',
      mapUrl: 'https://maps.example.test/1',
    });
  });

  it('starts from a hall template where the plan allows', async () => {
    const s = await studio(t);
    const hall = await ok(
      s.client.post<{ id: string }>(`${s.base}/halls`, {
        name: 'Банкетна',
        elements: [{ type: 'round', x: 300, y: 300, w: 150, h: 150, seatCount: 8 }],
      }),
      201,
    );
    const input = {
      ...weddingInput,
      events: [{ kind: 'banquet', startTime: '16:00' }],
      hallTemplateId: hall.id,
    };
    const wedding = await ok(s.client.post<{ id: string }>(`${s.base}/weddings`, input), 201);
    const event = await t.db.event.findFirstOrThrow({ where: { weddingId: wedding.id } });
    const floor = await ok(
      s.client.get<FloorPayloadDto>(`/weddings/${wedding.id}/events/${event.id}/floor`),
    );
    expect(floor.elements).toMatchObject([{ type: 'round', seatCount: 8 }]);

    // Refused as a whole: no half-made wedding stays behind.
    const before = await t.db.wedding.count();
    const eventless = await s.client.post(`${s.base}/weddings`, { ...input, events: [] });
    expect(errorCode(eventless)).toBe('validation_failed');
    const other = await studio(t);
    expect((await other.client.post(`${other.base}/weddings`, input)).status).toBe(404);
    expect(await t.db.wedding.count()).toBe(before);
  });
});

describe('the studio profile', () => {
  it('marks a venue, by its owner only', async () => {
    const s = await studio(t);
    const updated = await ok(
      s.client.patch<StudioDto>(s.base, { isVenue: true, website: 'https://venue.example' }),
    );
    expect(updated).toMatchObject({ isVenue: true, website: 'https://venue.example' });
    const member = await person(t, 'mgr');
    await join(t, s, `${s.base}/team/invites`, member);
    expect(errorCode(await member.client.patch(s.base, { isVenue: false }))).toBe('forbidden');
  });

  it('says on the wedding who runs it', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const owner = await person(t, 'pair');
    await join(t, s, weddingTeam(weddingId), owner, { kind: 'couple' });
    const wedding = await ok(owner.client.get<{ studio: object }>(`/weddings/${weddingId}`));
    expect(wedding.studio).toEqual({ id: s.studioId, name: 'Весільна Студія' });
  });
});

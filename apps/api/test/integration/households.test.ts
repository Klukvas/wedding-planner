import { mergePreviewResultSchema, splitResultSchema } from '@wp/core/contracts/guests';
import type { FloorPayloadDto } from '@wp/core/contracts/floor';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addHousehold,
  couple,
  linkOf,
  ok,
  openLink,
  tokenOf,
  nextIp,
  type Fixture,
  type Guest,
} from './fixtures.js';
import { buyFull } from './floor-fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
let other: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'families@example.test');
  other = await couple(t, 'families-other@example.test');
  await buyFull(t, f.weddingId, f.userId);
  for (const event of [f.events.ceremony, f.events.banquet]) {
    await ok(f.client.request('PUT', `${f.base}/events/${event}/floor`, {}));
  }
});
afterAll(() => t.close());

const names = (...list: string[]) => list.map((firstName) => ({ firstName, lastName: 'Бойко' }));
const family = (guests: string[], extra: object = {}) =>
  addHousehold(f, {
    guests: names(...guests),
    eventIds: [f.events.ceremony, f.events.banquet],
    ...extra,
  });

const read = (id: string) => ok(f.client.get<HouseholdDto>(`${f.base}/households/${id}`));
const guestId = (household: HouseholdDto, name: string) =>
  household.guests.find((g) => g.firstName === name)!.id;
const row = (id: string) => t.db.household.findUniqueOrThrow({ where: { id } });

const split = (id: string, body: object) => f.client.post(`${f.base}/households/${id}/split`, body);
const splitOff = async (household: HouseholdDto, people: string[], extra: object = {}) => {
  const { version } = await read(household.id);
  const body = { version, guestIds: people.map((n) => guestId(household, n)), ...extra };
  return splitResultSchema.parse(await ok(split(household.id, body)));
};

const preview = async (targetId: string, sourceId: string) =>
  mergePreviewResultSchema.parse(
    await ok(f.client.post(`${f.base}/households/${targetId}/merge/preview`, { sourceId })),
  );
const merge = async (targetId: string, sourceId: string, extra: object = {}) => {
  const { version, sourceVersion } = await preview(targetId, sourceId);
  return f.client.post<HouseholdDto>(`${f.base}/households/${targetId}/merge`, {
    sourceId,
    version,
    sourceVersion,
    ...extra,
  });
};

const answer = async (guest: Guest, extra: (ids: string[]) => object) => {
  const view = await guest.view();
  return ok(
    guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
      householdPublicId: view.householdPublicId,
      householdVersion: view.householdVersion,
      idempotencyKey: `families-${nextIp()}`,
      locale: 'uk',
      guests: [],
      ...extra(view.guests.map((g) => g.id)),
    }),
  );
};
const attend = (guest: Guest, message?: string) =>
  answer(guest, (ids) => ({
    message,
    guests: ids.map((id) => ({
      guestId: id,
      responses: [{ eventId: f.events.ceremony, status: 'attending' }],
    })),
  }));
const seen = async (guest: Guest) => (await guest.view()).guests.map((g) => g.firstName);

const rule = (type: 'apart' | 'together', members: object[], eventId = f.events.banquet) =>
  ok(f.client.post(`${f.base}/events/${eventId}/seating/rules`, { type, members }), 201);
const rulesOf = async (eventId = f.events.banquet) => {
  const rules = await t.db.seatingRule.findMany({
    where: { eventId, deletedAt: null },
    include: { members: true },
    orderBy: { createdAt: 'asc' },
  });
  return rules.map((r) => ({
    type: r.type,
    members: r.members.map((m) => m.householdId ?? m.guestId).sort(),
  }));
};

describe('splitting a family', () => {
  it('keeps a copied number with the same person through a split and merge', async () => {
    const household = await family(['Марія', 'Остап'], { phone: '+380670013945' });
    const id = guestId(household, 'Остап');
    const copy = await ok(
      f.client.post<{ id: string }>(`${f.base}/timeline/contacts`, {
        requestId: crypto.randomUUID(),
        source: 'guest',
        name: 'Остап Бойко',
        phoneE164: household.phoneE164,
        role: 'parent',
        guestId: id,
      }),
      201,
    );
    const contact = () => t.db.dayContact.findUnique({ where: { id: copy.id } });
    const { created } = await splitOff(household, ['Остап'], { phone: '+380670013946' });
    expect(await contact()).toMatchObject({ guestId: id, phoneE164: household.phoneE164 });
    await ok(merge(household.id, created.id));
    expect(await contact()).toMatchObject({ guestId: id, phoneE164: household.phoneE164 });
  });

  it('keeps the link with those who stay and gives the others a new one', async () => {
    const household = await family(['Анна', 'Борис', 'Віра'], {
      preferredLocale: 'en',
      email: 'boiko@example.test',
    });
    const url = await linkOf(f, household.id);
    const session = await openLink(t, url);
    await attend(session);

    const result = await splitOff(household, ['Віра'], { email: 'boiko@example.test' });
    expect(result.original.guests.map((g) => g.firstName)).toEqual(['Анна', 'Борис']);
    expect(result.created.guests.map((g) => g.firstName)).toEqual(['Віра']);
    const created = await row(result.created.id);
    expect(created).toMatchObject({ splitFromId: household.id, preferredLocale: 'en' });
    expect(created.respondedAt).not.toBeNull();
    expect(created.sentAt).toBeNull();

    // Answers travel with the person; events are copied.
    const moved = result.created.guests[0]!.id;
    expect(await t.db.eventResponse.count({ where: { guestId: moved, status: 'attending' } })).toBe(
      1,
    );
    expect(
      await t.db.householdEventInvite.count({ where: { householdId: result.created.id } }),
    ).toBe(2);

    // The old link and its open session show only who stayed.
    expect(await linkOf(f, household.id)).toBe(url);
    expect(await seen(session)).toEqual(['Анна', 'Борис']);
    const fresh = await linkOf(f, result.created.id);
    expect(tokenOf(fresh)).not.toBe(tokenOf(url));
    expect(await seen(await openLink(t, fresh))).toEqual(['Віра']);
  });

  it('issues no link when the family had none that works', async () => {
    const never = await family(['Галя', 'Гнат']);
    const first = await splitOff(never, ['Гнат']);
    expect(await t.db.inviteToken.count({ where: { householdId: first.created.id } })).toBe(0);

    const revoked = await family(['Дара', 'Денис']);
    await linkOf(f, revoked.id);
    await ok(f.client.request('DELETE', `${f.base}/households/${revoked.id}/invite-link`));
    const second = await splitOff(revoked, ['Денис']);
    expect(await t.db.inviteToken.count({ where: { householdId: second.created.id } })).toBe(0);
  });

  it('shares out companion places and keeps an opt-out with the address', async () => {
    const household = await family(['Ева', 'Еней'], {
      plusOnesAllowed: 3,
      email: 'quiet@example.test',
    });
    await t.db.household.update({
      where: { id: household.id },
      data: { emailOptOutAt: new Date() },
    });
    const result = await splitOff(household, ['Еней'], {
      plusOnesAllowed: 1,
      email: 'quiet@example.test',
    });
    expect(result.original.plusOnesAllowed).toBe(2);
    expect(result.created.plusOnesAllowed).toBe(1);
    expect((await row(result.created.id)).emailOptOutAt).not.toBeNull();
  });

  it('binds both parts by the rules of the family', async () => {
    const household = await family(['Жанна', 'Жора']);
    const enemies = await family(['Зіна']);
    const friends = await family(['Ігор']);
    await rule('apart', [{ householdId: household.id }, { householdId: enemies.id }]);
    await rule('together', [{ householdId: household.id }, { householdId: friends.id }]);
    const before = await rulesOf();
    const { created } = await splitOff(household, ['Жора']);
    const after = await rulesOf();
    expect(after).toHaveLength(before.length + 1);
    expect(after).toEqual(
      expect.arrayContaining([
        { type: 'apart', members: [household.id, enemies.id].sort() },
        { type: 'apart', members: [created.id, enemies.id].sort() },
        { type: 'together', members: [household.id, friends.id, created.id].sort() },
      ]),
    );
  });

  it('refuses to move everybody, strangers, or an outdated family', async () => {
    const household = await family(['Катя', 'Клим']);
    const stranger = await family(['Лесь']);
    const { version } = await read(household.id);
    const ids = household.guests.map((g) => g.id);
    const attempt = async (body: object) => errorCode(await split(household.id, body));
    expect(await attempt({ version, guestIds: ids })).toBe('validation_failed');
    expect(await attempt({ version, guestIds: [stranger.guests[0]!.id] })).toBe('not_found');
    expect(await attempt({ version: version + 1, guestIds: [ids[0]] })).toBe('stale_version');
    const foreign = await other.client.post(`${other.base}/households/${household.id}/split`, {
      version,
      guestIds: [ids[0]],
    });
    expect(foreign.status).toBe(404);
    expect((await read(household.id)).guests).toHaveLength(2);
  });
});

describe('merging families', () => {
  it('keeps both links working, unites events and carries the answers', async () => {
    const target = await family(['Марко'], {
      eventIds: [f.events.ceremony],
      email: 'marko@example.test',
      phone: '+380671234567',
      plusOnesAllowed: 1,
    });
    const source = await family(['Ніна'], {
      eventIds: [f.events.banquet],
      email: 'nina@example.test',
      plusOnesAllowed: 1,
    });
    const targetUrl = await linkOf(f, target.id);
    const sourceUrl = await linkOf(f, source.id);
    const first = await openLink(t, targetUrl);
    const second = await openLink(t, sourceUrl);
    await attend(first, 'Від Марка');
    await answer(second, () => ({ message: 'Від Ніни' }));

    const plan = await preview(target.id, source.id);
    expect(plan.allowed).toBe(true);
    expect(plan.result).toMatchObject({
      email: 'marko@example.test',
      plusOnesAllowed: 2,
      guests: 2,
      eventIds: [f.events.ceremony, f.events.banquet],
    });
    expect(plan.addedInvites).toEqual([
      { guestId: target.guests[0]!.id, eventIds: [f.events.banquet] },
      { guestId: source.guests[0]!.id, eventIds: [f.events.ceremony] },
    ]);
    expect(plan.conflicts).toContainEqual({
      code: 'email',
      kept: 'marko@example.test',
      dropped: 'nina@example.test',
    });

    const merged = await ok(merge(target.id, source.id, { email: 'nina@example.test' }));
    expect(merged.guests.map((g) => g.firstName)).toEqual(['Марко', 'Ніна']);
    expect(merged.email).toBe('nina@example.test');
    expect(await row(source.id)).toMatchObject({ mergedIntoId: target.id });
    expect((await row(source.id)).deletedAt).not.toBeNull();

    for (const guest of [first, second, await openLink(t, sourceUrl)]) {
      expect(await seen(guest)).toEqual(['Марко', 'Ніна']);
    }
    const view = await first.view();
    expect(view.message).toContain('Від Марка');
    expect(view.message).toContain('Від Ніни');
    // The newly added event waits for an answer.
    const banquet = await t.db.eventResponse.findMany({
      where: { eventId: f.events.banquet, guestId: { in: merged.guests.map((g) => g.id) } },
    });
    expect(banquet.filter((r) => r.status !== 'pending')).toEqual([]);
    expect(await t.db.responseRevision.count({ where: { householdId: source.id } })).toBe(0);
    expect(
      await t.db.activityLog.count({ where: { action: 'household.merged', entityId: target.id } }),
    ).toBe(1);
  });

  it('leaves a withdrawn link withdrawn', async () => {
    const target = await family(['Олег']);
    const source = await family(['Поля']);
    const oldUrl = await linkOf(f, source.id);
    await ok(f.client.request('DELETE', `${f.base}/households/${source.id}/invite-link`));
    await linkOf(f, target.id);
    await ok(merge(target.id, source.id));
    const reply = await t.client({ ip: nextIp() }).post('/public/guest-sessions', {
      token: tokenOf(oldUrl),
    });
    expect(errorCode(reply)).toBe('link_revoked');
  });

  it('rewrites rules and drops the one that only separated the two', async () => {
    const target = await family(['Роман']);
    const source = await family(['Соня']);
    const third = await family(['Тимур']);
    const event = f.events.ceremony;
    await rule('apart', [{ householdId: target.id }, { householdId: source.id }], event);
    await rule('together', [{ householdId: source.id }, { householdId: third.id }], event);
    const plan = await preview(target.id, source.id);
    expect(plan.rules.map((r) => r.outcome)).toEqual(['removed', 'rewritten']);
    await ok(merge(target.id, source.id));
    expect(await rulesOf(event)).toEqual([
      { type: 'together', members: [target.id, third.id].sort() },
    ]);
  });

  it('refuses a stale preview, a family with itself, and another wedding', async () => {
    const target = await family(['Уля']);
    const source = await family(['Федір']);
    const { version, sourceVersion } = await preview(target.id, source.id);
    await ok(f.client.patch(`${f.base}/households/${source.id}`, { note: 'x', version }));
    const post = (body: object) => f.client.post(`${f.base}/households/${target.id}/merge`, body);
    expect(errorCode(await post({ sourceId: source.id, version, sourceVersion: 99 }))).toBe(
      'stale_version',
    );
    expect(errorCode(await post({ sourceId: target.id, version, sourceVersion }))).toBe(
      'validation_failed',
    );
    const foreign = await other.client.post(`${other.base}/households/${target.id}/merge/preview`, {
      sourceId: source.id,
    });
    expect(foreign.status).toBe(404);
    expect((await row(source.id)).deletedAt).toBeNull();
  });
});

describe('a helper', () => {
  it('may split a family but not merge one away, and reads nothing without access', async () => {
    const target = await family(['Цезар', 'Чеслав']);
    const source = await family(['Шура']);
    const helper = t.client({ ip: nextIp() });
    const userId = await helper.register('families-helper@example.test');
    const member = await t.db.weddingMember.create({
      data: { weddingId: f.weddingId, userId, role: 'helper', sections: ['guests'] },
    });
    const url = `${f.base}/households/${target.id}`;
    for (const path of ['merge/preview', 'merge']) {
      const body = { sourceId: source.id, version: 0, sourceVersion: 0 };
      const reply = await helper.post(`${url}/${path}`, path === 'merge' ? body : {});
      expect([reply.status, errorCode(reply)]).toEqual([403, 'forbidden']);
    }
    const { version } = await read(target.id);
    const body = { version, guestIds: [target.guests[0]!.id] };
    await ok(helper.post(`${url}/split`, body));
    await t.db.weddingMember.update({ where: { id: member.id }, data: { sections: ['seating'] } });
    expect((await helper.post(`${url}/split`, body)).status).toBe(403);
  });
});

describe('deleting a seated guest', () => {
  it('asks first and then frees the seat for open editors', async () => {
    const household = await family(['Христя', 'Юрко']);
    const base = `${f.base}/events/${f.events.banquet}`;
    const { element } = await ok(
      f.client.post<{ element: { id: string } }>(`${base}/floor/elements`, {
        type: 'round',
        x: 500,
        y: 500,
      }),
      201,
    );
    const guest = household.guests[0]!.id;
    await ok(
      f.client.post(`${base}/seating/batch`, {
        ops: [{ guestId: guest, expect: null, to: { elementId: element.id, seatIndex: 0 } }],
      }),
    );
    const before = await ok(f.client.get<FloorPayloadDto>(`${base}/floor`));

    const refused = await f.client.request('DELETE', `${f.base}/guests/${guest}`);
    expect(errorCode(refused)).toBe('confirmation_required');
    await ok(f.client.request('DELETE', `${f.base}/guests/${guest}?confirm=true`), 204);
    const after = await ok(f.client.get<FloorPayloadDto>(`${base}/floor`));
    expect(after.plan.revision).toBeGreaterThan(before.plan.revision);
    expect(after.assignments.filter((a) => a.seat && a.guestId === guest)).toEqual([]);
  });
});

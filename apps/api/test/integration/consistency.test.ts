import { dietaryListSchema, type HouseholdDto } from '@wp/core/contracts/guests';
import { inviteLinkSchema, sendListSchema } from '@wp/core/contracts/invites';
import { feedSchema } from '@wp/core/contracts/rsvp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lockHouseholds, transact, type Tx } from '../../src/infra/transaction.js';
import {
  addHousehold,
  couple,
  linkOf,
  nextIp,
  ok,
  openLink,
  type Fixture,
  type Guest,
} from './fixtures.js';
import { errorCode, startTestApp, type Client, type Reply, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'consistency@example.test');
});
afterAll(() => t.close());

const ROUNDS = 20;

const household = (names: string[] = ['Ада'], extra: object = {}) =>
  addHousehold(f, { guests: names.map((firstName) => ({ firstName })), ...extra });

const read = (id: string) => ok(f.client.get<HouseholdDto>(`${f.base}/households/${id}`));

async function invited(id: string): Promise<Guest> {
  return openLink(t, await linkOf(f, id));
}

let key = 0;
async function form(guest: Guest, extra: object) {
  const view = await guest.view();
  return {
    householdPublicId: view.householdPublicId,
    householdVersion: view.householdVersion,
    idempotencyKey: `consistency-${(key += 1)}`,
    locale: 'uk',
    guests: [],
    ...extra,
  };
}
const submit = (guest: Guest, payload: object) =>
  guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, payload);

const bulk = (body: object) => f.client.post(`${f.base}/guests/bulk`, body);
const remove = (path: string) => f.client.request('DELETE', `${f.base}${path}`);
const putDietary = (guestId: string, text = 'горіхи') =>
  f.client.request('PUT', `${f.base}/guests/${guestId}/dietary`, { text, consentAttested: true });

/** Waits until a request is stuck behind a lock the test holds. */
async function somebodyBlocked(): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    const [row] = await t.db.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS "waiting" FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Nothing is waiting for the lock');
}

/**
 * Makes `request` arrive while another writer holds the household: `first` runs before the
 * request starts, `then` once it is stuck.
 */
async function whileHeld<T>(
  householdId: string,
  request: () => Promise<T>,
  then: (tx: Tx) => Promise<unknown>,
  first: (tx: Tx) => Promise<unknown> = async () => {},
): Promise<T> {
  let pending: Promise<T> | undefined;
  await t.db.$transaction(
    async (tx) => {
      await lockHouseholds(tx, [householdId]);
      await first(tx);
      pending = request();
      await somebodyBlocked();
      await then(tx);
    },
    { timeout: 20_000 },
  );
  return pending!;
}

const addCompanion = (tx: Tx, householdId: string) =>
  tx.guest.create({
    data: { weddingId: f.weddingId, householdId, firstName: 'Ліна', isPlusOne: true },
  });

const survivorsInDeletedHouseholds = () =>
  t.db.guest.count({
    where: { weddingId: f.weddingId, deletedAt: null, household: { deletedAt: { not: null } } },
  });

describe('bulk delete against a companion being added', () => {
  it('sees the companion that was added while it waited for the household', async () => {
    const h = await household();
    const reply = await whileHeld(
      h.id,
      () => bulk({ action: 'delete', householdIds: [h.id] }),
      (tx) => addCompanion(tx, h.id),
    );
    expect(reply.status).toBe(200);
    expect(await survivorsInDeletedHouseholds()).toBe(0);
  });

  it('leaves nobody behind over many simultaneous pairs', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const h = await household(['Ада'], { plusOnesAllowed: 1 });
      const guest = await invited(h.id);
      const payload = await form(guest, { plusOnes: [{ firstName: 'Ліна', responses: [] }] });
      const [answer, deleted] = await Promise.all([
        submit(guest, payload),
        bulk({ action: 'delete', householdIds: [h.id] }),
      ]);
      expect(deleted.status).toBe(200);
      expect(answer.status).toBeLessThan(500);
    }
    expect(await survivorsInDeletedHouseholds()).toBe(0);
  });
});

describe('deleting an event while guests answer it', () => {
  const newEvent = async () =>
    (
      await ok(
        f.client.post<{ id: string }>(`${f.base}/events`, {
          kind: 'other',
          startTime: '12:00',
          inviteAll: false,
        }),
        201,
      )
    ).id;

  it('waits for the answer instead of deadlocking with it', async () => {
    const eventId = await newEvent();
    const h = await household(['Ян', 'Яна'], { eventIds: [eventId] });
    const [one, two] = h.guests;
    const answer = (guestId: string) => ({ weddingId: f.weddingId, eventId, guestId });
    await t.db.eventResponse.create({ data: answer(one!.id) });

    const reply = await whileHeld(
      h.id,
      () => remove(`/events/${eventId}?confirm=true`),
      (tx) => tx.eventResponse.create({ data: answer(two!.id) }),
      (tx) => tx.eventResponse.updateMany({ where: { eventId }, data: { status: 'declined' } }),
    );
    expect(reply.status).toBe(204);
  });

  it('never fails with a server error over many simultaneous pairs', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const eventId = await newEvent();
      const h = await household(['Ян', 'Яна'], { eventIds: [eventId] });
      const [one, two] = h.guests;
      await t.db.eventResponse.create({
        data: { weddingId: f.weddingId, eventId, guestId: one!.id, status: 'declined' },
      });
      const guest = await invited(h.id);
      const attending = [{ eventId, status: 'attending' }];
      const payload = await form(guest, {
        guests: [one, two].map((g) => ({ guestId: g!.id, responses: attending })),
      });
      const [answered, deleted] = await Promise.all([
        submit(guest, payload),
        remove(`/events/${eventId}?confirm=true`),
      ]);
      expect(deleted.status).toBe(204);
      expect([200, 409]).toContain(answered.status);
    }
  });

  it('makes a page that shows the removed event reload', async () => {
    const eventId = await newEvent();
    const h = await household(['Ян'], { eventIds: [eventId] });
    const guest = await invited(h.id);
    const payload = await form(guest, {
      guests: [{ guestId: h.guests[0]!.id, responses: [{ eventId, status: 'attending' }] }],
    });
    await ok(remove(`/events/${eventId}`), 204);
    expect(errorCode(await submit(guest, payload))).toBe('stale_version');
  });

  it('asks first when the event has a floor plan and nothing else', async () => {
    const eventId = await newEvent();
    await t.db.floorPlan.create({
      data: { weddingId: f.weddingId, eventId, widthCm: 2000, heightCm: 1000 },
    });
    const refused = await f.client.request<{ error: { details: object } }>(
      'DELETE',
      `${f.base}/events/${eventId}`,
    );
    expect(errorCode(refused)).toBe('confirmation_required');
    expect(refused.body.error.details).toMatchObject({ answers: 0, seats: 0, floorPlan: true });
    await ok(remove(`/events/${eventId}?confirm=true`), 204);
  });
});

describe('transactions the database gives up on', () => {
  it.each([
    ['a raw lock', (tx: Tx, id: string) => lockHouseholds(tx, [id])],
    [
      'a model update',
      (tx: Tx, id: string) => tx.household.update({ where: { id }, data: { note: 'x' } }),
    ],
  ])('runs again after a deadlock on %s', async (_name, take) => {
    const a = (await household()).id;
    const b = (await household()).id;
    let attempts = 0;
    let arrived = 0;
    let open = () => {};
    const bothHold = new Promise<void>((resolve) => (open = resolve));
    const run = (first: string, second: string) =>
      transact(t.db, async (tx) => {
        attempts += 1;
        await take(tx, first);
        if ((arrived += 1) === 2) open();
        await bothHold;
        await take(tx, second);
      });
    await Promise.all([run(a, b), run(b, a)]);
    expect(attempts).toBe(3);
  });
});

describe('answers entered by the couple', () => {
  const set = (h: HouseholdDto, householdVersion: number | undefined, status: string) =>
    f.client.request('PUT', `${f.base}/households/${h.id}/responses`, {
      householdVersion,
      guests: [{ guestId: h.guests[0]!.id, responses: [{ eventId: f.events.banquet, status }] }],
    });

  it('does not overwrite what the guest has answered since', async () => {
    const h = await household();
    const guest = await invited(h.id);
    const payload = await form(guest, {
      guests: [
        {
          guestId: h.guests[0]!.id,
          responses: [{ eventId: f.events.banquet, status: 'attending' }],
        },
      ],
    });
    expect((await submit(guest, payload)).status).toBe(200);

    const stale = await set(h, h.version, 'declined');
    expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
    expect(errorCode(await set(h, undefined, 'declined'))).toBe('validation_failed');
    const current = await read(h.id);
    expect(current.guests[0]!.responses[0]!.status).toBe('attending');
    expect((await set(h, current.version, 'declined')).status).toBe(200);
  });

  it('lets one of the two sides win over many simultaneous pairs', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const h = await household();
      const guest = await invited(h.id);
      const payload = await form(guest, {
        guests: [
          {
            guestId: h.guests[0]!.id,
            responses: [{ eventId: f.events.banquet, status: 'attending' }],
          },
        ],
      });
      const replies = await Promise.all([
        submit(guest, payload),
        set(h, payload.householdVersion, 'declined'),
      ]);
      expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    }
  });
});

async function helper(email: string, sections: string[]): Promise<Client> {
  const client = t.client({ ip: nextIp() });
  const userId = await client.register(email);
  await t.db.weddingMember.create({
    data: { weddingId: f.weddingId, userId, role: 'helper', sections },
  });
  return client;
}

describe('what a helper is told', () => {
  it('does not count unread entries about dietary data only', async () => {
    const blind = await helper('unread@example.test', ['guests']);
    const h = await household();
    await ok(blind.post(`${f.base}/feed/seen`), 204);
    await ok(f.client.post(`${f.base}/feed/seen`), 204);
    await ok(putDietary(h.guests[0]!.id), 204);
    const unread = async (client: Client) =>
      feedSchema.parse(await ok(client.get(`${f.base}/feed`))).unread;
    expect(await unread(blind)).toBe(0);
    expect(await unread(f.client)).toBe(1);

    // An entry with anything else in it still counts.
    const guest = await invited(h.id);
    const payload = await form(guest, {
      guests: [
        {
          guestId: h.guests[0]!.id,
          responses: [{ eventId: f.events.banquet, status: 'attending' }],
          dietary: { text: 'мед', consent: true },
        },
      ],
    });
    expect((await submit(guest, payload)).status).toBe(200);
    expect(await unread(blind)).toBe(1);
    expect(await unread(f.client)).toBe(2);
  });

  it('keeps contacts and links from a helper without guests', async () => {
    const sender = await helper('sender@example.test', ['invitation']);
    const h = await household(['Ада'], { phone: '+380671234567', email: 'ada@example.test' });
    const url = await linkOf(f, h.id);
    const list = sendListSchema.parse(await ok(sender.get(`${f.base}/invite-links`)));
    expect(list.households.filter((x) => x.url || x.phoneE164 || x.email)).toEqual([]);
    const path = `${f.base}/households/${h.id}/invite-link`;
    for (const reply of [await sender.get(path), await sender.post(path)]) {
      expect(inviteLinkSchema.parse(reply.body).url).toBeNull();
    }

    const both = await helper('both@example.test', ['invitation', 'guests']);
    const full = sendListSchema.parse(await ok(both.get(`${f.base}/invite-links`)));
    expect(full.households.find((x) => x.householdId === h.id)).toMatchObject({
      url,
      phoneE164: '+380671234567',
      email: 'ada@example.test',
    });
  });
});

describe('dietary data of deleted guests', () => {
  const notesLeft = () =>
    t.db.dietaryNote.count({
      where: { weddingId: f.weddingId, text: { not: null }, guest: { deletedAt: { not: null } } },
    });

  it.each([
    ['one guest', (h: HouseholdDto) => `/guests/${h.guests[0]!.id}`],
    ['a household', (h: HouseholdDto) => `/households/${h.id}`],
  ])('is erased and journalled with %s, after asking', async (_name, path) => {
    const h = await household(['Ада', 'Богдан']);
    const guestId = h.guests[0]!.id;
    await ok(putDietary(guestId), 204);

    const refused = (await remove(path(h))) as Reply<{ error: { details: object } }>;
    expect(errorCode(refused)).toBe('confirmation_required');
    expect(refused.body.error.details).toEqual({
      seats: 0,
      dietaryNotes: 1,
      dayContacts: 0,
      ...(path(h).startsWith('/households/')
        ? { guestIds: h.guests.map((g) => g.id), guestNames: ['Ада', 'Богдан'] }
        : {}),
    });
    const ids = h.guests.map((g) => g.id).join(',');
    await ok(remove(`${path(h)}?confirm=true&confirmedGuestIds=${ids}`), 204);

    const note = await t.db.dietaryNote.findUniqueOrThrow({ where: { guestId } });
    expect(note.text).toBeNull();
    expect(note.withdrawnAt).not.toBeNull();
    expect(
      await t.db.deletionRequest.count({ where: { kind: 'dietary_withdrawal', guestId } }),
    ).toBe(1);

    await ok(f.client.post(`${f.base}${path(h)}/restore`));
    const notes = dietaryListSchema.parse(await ok(f.client.get(`${f.base}/dietary`))).notes;
    expect(notes.filter((n) => n.guestId === guestId)).toEqual([]);
  });

  it('is erased by a bulk delete', async () => {
    const h = await household();
    await ok(putDietary(h.guests[0]!.id), 204);
    const body = { action: 'delete', householdIds: [h.id] };
    expect(errorCode(await bulk(body))).toBe('confirmation_required');
    await ok(bulk({ ...body, confirm: true, confirmedGuestIds: [h.guests[0]!.id] }));
    expect(await notesLeft()).toBe(0);
  });

  it('is not written back by a save that was waiting for the delete', async () => {
    const h = await household();
    const guestId = h.guests[0]!.id;
    const reply = await whileHeld(
      h.id,
      () => putDietary(guestId),
      (tx) => tx.guest.update({ where: { id: guestId }, data: { deletedAt: new Date() } }),
    );
    expect(reply.status).toBe(404);
    expect(await notesLeft()).toBe(0);
  });

  it('does not survive over many simultaneous saves and deletes', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const h = await household(['Ада', 'Богдан']);
      const guestId = h.guests[0]!.id;
      const [saved, deleted] = await Promise.all([
        putDietary(guestId),
        remove(`/guests/${guestId}?confirm=true`),
      ]);
      expect([204, 404]).toContain(saved.status);
      expect(deleted.status).toBe(204);
    }
    expect(await notesLeft()).toBe(0);
  });
});

describe('control characters', () => {
  const bad = ['a\u0000b', 'a\u0007b', 'a\ud800b'];

  it('are a validation error, not a server error', async () => {
    const h = await household();
    for (const text of bad) {
      const replies = [
        await f.client.post(`${f.base}/households`, { guests: [{ firstName: text }] }),
        await f.client.patch(`${f.base}/households/${h.id}`, { note: text, version: h.version }),
        await f.client.post(`${f.base}/events`, {
          kind: 'other',
          startTime: '10:00',
          title: { uk: text },
        }),
        await f.client.patch(`${f.base}/settings`, { city: text }),
        await putDietary(h.guests[0]!.id, text),
      ];
      expect(replies.map(errorCode)).toEqual(Array(5).fill('validation_failed'));
    }
    const guest = await invited(h.id);
    const message = await submit(guest, await form(guest, { message: 'a\u0000b' }));
    expect(errorCode(message)).toBe('validation_failed');
  });

  it('are replaced in a pasted list, which keeps line breaks', async () => {
    const preview = await ok(
      f.client.post<{ importId: string; summary: { guests: number } }>(
        `${f.base}/guests/import/preview`,
        { text: 'Нуль\u0000 Байт\nДругий Рядок' },
      ),
    );
    expect(preview.summary.guests).toBe(2);
    await ok(f.client.post(`${f.base}/guests/import/commit`, { importId: preview.importId }));
  });
});

describe('restoring', () => {
  const members = (householdId: string) =>
    t.db.guest.findMany({ where: { householdId, deletedAt: null }, orderBy: { position: 'asc' } });

  it('in bulk brings back only who left with the household', async () => {
    const h = await household(['Ада', 'Богдан']);
    await ok(remove(`/guests/${h.guests[0]!.id}`), 204);
    await ok(remove(`/households/${h.id}`), 204);
    expect(await ok(bulk({ action: 'restore', householdIds: [h.id] }))).toEqual({
      guests: 1,
      households: 1,
    });
    expect((await members(h.id)).map((g) => g.firstName)).toEqual(['Богдан']);
  });

  it('cannot make a household larger than allowed', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `Гість${i}`);
    const h = await household(names);
    const guestId = h.guests[0]!.id;
    await ok(remove(`/guests/${guestId}`), 204);
    await ok(f.client.post(`${f.base}/households/${h.id}/guests`, { firstName: 'Новий' }), 201);
    const replies = [
      await f.client.post(`${f.base}/guests/${guestId}/restore`),
      await bulk({ action: 'restore', guestIds: [guestId] }),
    ];
    expect(replies.map(errorCode)).toEqual(['limit_reached', 'limit_reached']);
    expect(await members(h.id)).toHaveLength(30);
  });

  it('cannot revive a household that was merged away', async () => {
    const h = await household(['Ада', 'Богдан']);
    const guestId = h.guests[0]!.id;
    await ok(remove(`/guests/${guestId}`), 204);
    await t.db.household.update({
      where: { id: h.id },
      data: { deletedAt: new Date(), mergedIntoId: 'another' },
    });
    const replies = [
      await f.client.post(`${f.base}/guests/${guestId}/restore`),
      await bulk({ action: 'restore', guestIds: [guestId] }),
      await bulk({ action: 'restore', householdIds: [h.id] }),
    ];
    expect(replies.map(errorCode)).toEqual(Array(3).fill('not_found'));
  });
});

describe('companions of a full household', () => {
  it('cannot be added by the guest', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `Гість${i}`);
    const h = await household(names, { plusOnesAllowed: 1 });
    const guest = await invited(h.id);
    expect((await guest.view()).plusOnes).toEqual({ allowed: 1, remaining: 0 });
    const reply = await submit(
      guest,
      await form(guest, { plusOnes: [{ firstName: 'Зайвий', responses: [] }] }),
    );
    expect(errorCode(reply)).toBe('limit_reached');
  });
});

describe('a revoked link', () => {
  it('is not replaced by marking the invitation as sent', async () => {
    const h = await household();
    const path = `${f.base}/households/${h.id}`;
    await linkOf(f, h.id);
    await ok(remove(`/households/${h.id}/invite-link`));
    const reply = await f.client.post(`${path}/deliveries`, { channel: 'telegram' });
    expect([reply.status, errorCode(reply)]).toEqual([409, 'link_reissue_required']);
    expect(await t.db.inviteToken.count({ where: { householdId: h.id, revokedAt: null } })).toBe(0);

    await ok(f.client.post(`${path}/invite-link/reissue`));
    await ok(f.client.post(`${path}/deliveries`, { channel: 'telegram' }));
  });
});

describe('plus-ones in an import', () => {
  it('are clipped in the preview as in the list, with a warning', async () => {
    const preview = await ok(
      f.client.post<{
        importId: string;
        households: { plusOnes: number }[];
        issues: { code: string }[];
      }>(`${f.base}/guests/import/preview`, { text: 'Многолюдний Гість +25' }),
    );
    expect(preview.households[0]!.plusOnes).toBe(10);
    expect(preview.issues.map((i) => i.code)).toEqual(['too_many_plus_ones']);
    await ok(f.client.post(`${f.base}/guests/import/commit`, { importId: preview.importId }));
    const stored = await t.db.household.findFirstOrThrow({
      where: { weddingId: f.weddingId, guests: { some: { firstName: 'Многолюдний' } } },
    });
    expect(stored.plusOnesAllowed).toBe(10);
  });
});

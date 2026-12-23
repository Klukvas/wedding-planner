import { householdSchema, type HouseholdDto } from '@wp/core/contracts/guests';
import { feedSchema, guestViewSchema, type GuestViewDto } from '@wp/core/contracts/rsvp';
import { overviewSchema } from '@wp/core/contracts/wedding';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addHousehold,
  couple,
  linkOf,
  ok,
  openLink,
  wizardInput,
  type Fixture,
  type Guest,
} from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
let dishes: { fish: string; kids: string };

beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'rsvp@example.test');
  dishes = await menu(f);
});
afterAll(() => t.close());
afterEach(() => {
  vi.useRealTimers();
});

async function menu(target: Fixture) {
  const add = (input: object) =>
    ok(
      target.client.post<{ id: string }>(
        `${target.base}/events/${target.events.banquet}/menu`,
        input,
      ),
      201,
    );
  const fish = await add({ label: { uk: 'Судак' }, kind: 'fish' });
  const kids = await add({ label: { uk: 'Дитяче' }, isChildMenu: true });
  return { fish: fish.id, kids: kids.id };
}

const family = (target: Fixture, extra: object = {}) =>
  addHousehold(target, {
    plusOnesAllowed: 1,
    guests: ['Іван', 'Марія', 'Остап', 'Соломія', 'Назар'].map((firstName, i) => ({
      firstName,
      lastName: 'Мельник',
      ageGroup: i === 4 ? 'child' : 'adult',
    })),
    ...extra,
  });

async function invited(target: Fixture, household: HouseholdDto) {
  return openLink(t, await linkOf(target, household.id));
}

let key = 0;
const body = (view: GuestViewDto, extra: object = {}) => ({
  householdPublicId: view.householdPublicId,
  householdVersion: view.householdVersion,
  idempotencyKey: `submit-${(key += 1)}`,
  locale: 'uk',
  guests: [],
  ...extra,
});

const submit = (guest: Guest, payload: object) =>
  guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, payload);

const sent = async (guest: Guest, payload: object) =>
  guestViewSchema.parse(await ok(submit(guest, payload)));

describe('a family of five with a child and a companion', () => {
  it('sees only its events, answers two of three, then changes its mind', async () => {
    const household = await family(f, { eventIds: [f.events.ceremony, f.events.banquet] });
    const guest = await invited(f, household);
    const view = await guest.view();
    expect(view.events.map((e) => e.kind)).toEqual(['ceremony', 'banquet']);
    expect(view.guests).toHaveLength(5);
    expect(view.answers).toBe('open');
    expect(view.plusOnes).toEqual({ allowed: 1, remaining: 1 });

    const both = (menuOptionId?: string) => [
      { eventId: f.events.ceremony, status: 'attending' },
      { eventId: f.events.banquet, status: 'attending', menuOptionId },
    ];
    const answered = await sent(
      guest,
      body(view, {
        guests: view.guests.map((g) => ({
          guestId: g.id,
          responses: both(g.ageGroup === 'child' ? dishes.kids : dishes.fish),
          needsTransfer: g.firstName === 'Іван',
        })),
        plusOnes: [{ firstName: 'Ліна', responses: both(dishes.fish) }],
        message: 'Дякуємо',
      }),
    );
    expect(answered.guests).toHaveLength(6);
    expect(answered.guests.at(-1)).toMatchObject({ firstName: 'Ліна', isPlusOne: true });
    expect(answered.plusOnes.remaining).toBe(0);
    expect(answered.message).toBe('Дякуємо');
    expect(answered.respondedAt).not.toBeNull();
    expect(answered.householdVersion).toBeGreaterThan(view.householdVersion);

    const changed = await sent(
      guest,
      body(answered, {
        guests: [
          {
            guestId: answered.guests[1]!.id,
            responses: [{ eventId: f.events.banquet, status: 'declined' }],
          },
        ],
      }),
    );
    expect(changed.guests[1]!.responses).toEqual([
      { eventId: f.events.ceremony, status: 'attending', menuOptionId: null },
      { eventId: f.events.banquet, status: 'declined', menuOptionId: null },
    ]);

    const feed = feedSchema.parse(await ok(f.client.get(`${f.base}/feed`)));
    expect(feed.entries[0]).toMatchObject({ actorType: 'guest', householdId: household.id });
    expect(feed.entries[0]!.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'status', from: 'attending', to: 'declined' }),
        expect.objectContaining({ field: 'dish', from: dishes.fish, to: null }),
      ]),
    );
    expect(feed.unread).toBeGreaterThanOrEqual(2);
    await ok(f.client.post(`${f.base}/feed/seen`), 204);
    expect(feedSchema.parse(await ok(f.client.get(`${f.base}/feed`))).unread).toBe(0);

    const overview = overviewSchema.parse(await ok(f.client.get(`${f.base}/overview`)));
    const banquet = overview.events.find((e) => e.eventId === f.events.banquet)!;
    expect(banquet).toMatchObject({ invited: 6, coming: 5, notComing: 1, childrenComing: 1 });
    expect(banquet.byDish).toEqual(
      expect.arrayContaining([
        { menuOptionId: dishes.fish, count: 4 },
        { menuOptionId: dishes.kids, count: 1 },
      ]),
    );
    expect(overview.latest[0]!.householdId).toBe(household.id);
    expect(overview.checklist.find((c) => c.key === 'events')!.done).toBe(true);
  });

  it('validates dishes, events, members and the companion limit', async () => {
    const household = await family(f, { eventIds: [f.events.banquet], plusOnesAllowed: 0 });
    const guest = await invited(f, household);
    const view = await guest.view();
    const one = (responses: object[], guestId = view.guests[0]!.id) =>
      body(view, { guests: [{ guestId, responses }] });

    const replies = [
      await submit(
        guest,
        one([{ eventId: f.events.banquet, status: 'attending', menuOptionId: dishes.kids }]),
      ),
      await submit(
        guest,
        one([{ eventId: f.events.banquet, status: 'attending', menuOptionId: 'nope' }]),
      ),
      await submit(guest, one([{ eventId: f.events.ceremony, status: 'attending' }])),
      await submit(guest, one([], 'someone-else')),
    ];
    expect(replies.map(errorCode)).toEqual(Array(4).fill('validation_failed'));
    const plus = await submit(guest, body(view, { plusOnes: [{ firstName: 'X', responses: [] }] }));
    expect(errorCode(plus)).toBe('plus_one_limit');
    // Nothing of a refused submission stays behind.
    expect((await guest.view()).householdVersion).toBe(view.householdVersion);
  });

  it('does not let one family write for another on the same phone', async () => {
    const first = await invited(f, await family(f));
    const second = await invited(f, await family(f));
    const firstView = await first.view();
    const secondView = await second.view();
    const stale = await submit(second, body(firstView));
    expect([stale.status, errorCode(stale)]).toEqual([409, 'household_mismatch']);
    const foreign = await submit(
      second,
      body(secondView, { guests: [{ guestId: firstView.guests[0]!.id, responses: [] }] }),
    );
    expect(errorCode(foreign)).toBe('validation_failed');
    const withdraw = await second.client.post(`/guest/${f.publicId}/dietary/withdraw`, {
      householdPublicId: secondView.householdPublicId,
      householdVersion: secondView.householdVersion,
      guestId: firstView.guests[0]!.id,
    });
    expect(withdraw.status).toBe(404);
  });

  it('needs the CSRF token of the guest session', async () => {
    const guest = await invited(f, await family(f));
    const view = await guest.view();
    const token = guest.client.csrf;
    guest.client.csrf = undefined;
    expect(errorCode(await submit(guest, body(view)))).toBe('csrf_failed');
    guest.client.csrf = token;
    expect((await submit(guest, body(view))).status).toBe(200);
  });
});

describe('dietary consent', () => {
  const SECRET = 'арахіс-і-ще-щось';

  it('stores nothing without the box, keeps the text out of history, and can be withdrawn', async () => {
    const guest = await invited(f, await family(f));
    const view = await guest.view();
    const guestId = view.guests[0]!.id;
    const withDiet = (consent: boolean, from = view) =>
      body(from, {
        guests: [{ guestId, responses: [], dietary: { text: SECRET, consent } }],
      });

    expect(errorCode(await submit(guest, withDiet(false)))).toBe('consent_required');
    expect(await t.db.dietaryNote.count({ where: { guestId } })).toBe(0);

    const saved = await sent(guest, withDiet(true));
    expect(saved.guests[0]!.hasDietary).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(SECRET);
    const note = await t.db.dietaryNote.findUniqueOrThrow({ where: { guestId } });
    expect(note).toMatchObject({ text: SECRET, consentSource: 'guest', consentLocale: 'uk' });
    expect(note.consentAt).not.toBeNull();
    const history = JSON.stringify([
      await t.db.responseRevision.findMany(),
      await t.db.activityLog.findMany(),
    ]);
    expect(history).not.toContain(SECRET);

    const list = await ok(f.client.get<{ notes: { text: string }[] }>(`${f.base}/dietary`));
    expect(list.notes.map((n) => n.text)).toContain(SECRET);

    // Past the reply date answers close, withdrawal does not.
    await ok(f.client.patch(`${f.base}/settings`, { rsvpDeadline: '2020-01-01' }));
    const late = await guest.view();
    expect(late.answers).toBe('contact_couple');
    expect(errorCode(await submit(guest, body(late)))).toBe('deadline_passed');
    const withdrawn = guestViewSchema.parse(
      await ok(
        guest.client.post(`/guest/${f.publicId}/dietary/withdraw`, {
          householdPublicId: late.householdPublicId,
          householdVersion: late.householdVersion,
          guestId,
        }),
      ),
    );
    expect(withdrawn.guests[0]!.hasDietary).toBe(false);
    const after = await t.db.dietaryNote.findUniqueOrThrow({ where: { guestId } });
    expect(after.text).toBeNull();
    expect(after.withdrawnAt).not.toBeNull();
    await expect(t.db.deletionRequest.findMany({ where: { guestId } })).resolves.toMatchObject([
      { kind: 'dietary_withdrawal', weddingId: f.weddingId },
    ]);
    // The couple is told it was withdrawn, not merely that something changed, and never what.
    const feed = feedSchema.parse(await ok(f.client.get(`${f.base}/feed`)));
    expect(feed.entries[0]!.changes).toEqual([
      expect.objectContaining({ guestId, field: 'dietary', from: null, to: 'withdrawn' }),
    ]);
    expect(JSON.stringify(feed)).not.toContain(SECRET);
    await ok(f.client.patch(`${f.base}/settings`, { rsvpDeadline: null }));
  });

  it('needs the same attestation from the couple', async () => {
    const household = await family(f);
    const url = `${f.base}/guests/${household.guests[0]!.id}/dietary`;
    const refused = await f.client.request('PUT', url, { text: 'горіхи', consentAttested: false });
    expect(errorCode(refused)).toBe('consent_required');
    await ok(f.client.request('PUT', url, { text: 'горіхи', consentAttested: true }), 204);
    const note = await t.db.dietaryNote.findUniqueOrThrow({
      where: { guestId: household.guests[0]!.id },
    });
    expect(note).toMatchObject({ consentSource: 'couple', consentByUserId: f.userId });
    await ok(f.client.request('DELETE', url), 204);
    await expect(
      t.db.dietaryNote.findUniqueOrThrow({ where: { guestId: household.guests[0]!.id } }),
    ).resolves.toMatchObject({ text: null });
  });
});

describe('concurrent submits', () => {
  it('lets exactly one of two relatives win and reloads the others', async () => {
    const guest = await invited(f, await family(f));
    const view = await guest.view();
    const replies = await Promise.all(
      Array.from({ length: 8 }, () =>
        submit(guest, body(view, { plusOnes: [{ firstName: 'Ліна', responses: [] }] })),
      ),
    );
    expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
    expect(replies.filter((r) => errorCode(r) === 'stale_version')).toHaveLength(7);
    expect((await guest.view()).guests).toHaveLength(6);
  });

  it('applies a repeated request once', async () => {
    const household = await family(f);
    const guest = await invited(f, household);
    const view = await guest.view();
    const payload = body(view, { plusOnes: [{ firstName: 'Ліна', responses: [] }] });
    const replies = await Promise.all(Array.from({ length: 5 }, () => submit(guest, payload)));
    expect(replies.map((r) => r.status)).toEqual(Array(5).fill(200));
    expect((await guest.view()).guests).toHaveLength(6);
    expect(await t.db.responseRevision.count({ where: { householdId: household.id } })).toBe(1);
  });
});

describe('reply date in the wedding timezone', () => {
  it('accepts until local midnight in New York, not UTC midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-05-02T03:30:00Z'));
    const ny = await couple(t, 'ny@example.test', {
      ...wizardInput,
      timezone: 'America/New_York',
    });
    await ok(ny.client.patch(`${ny.base}/settings`, { rsvpDeadline: '2030-05-01' }));
    const guest = await invited(ny, await family(ny));
    const view = await guest.view();
    expect(view.answers).toBe('open');
    const first = body(view);
    expect((await submit(guest, first)).status).toBe(200);

    vi.setSystemTime(new Date('2030-05-02T04:00:01Z'));
    const closed = await guest.view();
    expect(closed.answers).toBe('contact_couple');
    const late = await submit(guest, body(closed));
    expect([late.status, errorCode(late)]).toEqual([409, 'deadline_passed']);
    // A retry of the accepted request is still answered as accepted.
    expect((await submit(guest, first)).status).toBe(200);
  });
});

describe('answers entered by the couple', () => {
  it('writes them as theirs and resets them', async () => {
    const household = await family(f);
    const guestId = household.guests[0]!.id;
    let version = household.version;
    const set = async (status: string) => {
      const saved = householdSchema.parse(
        await ok(
          f.client.request('PUT', `${f.base}/households/${household.id}/responses`, {
            householdVersion: version,
            guests: [{ guestId, responses: [{ eventId: f.events.banquet, status }] }],
          }),
        ),
      );
      version = saved.version;
      return saved;
    };
    const attending = await set('attending');
    expect(attending.guests[0]!.responses[0]).toMatchObject({
      status: 'attending',
      source: 'user',
    });
    expect(attending.respondedAt).not.toBeNull();
    expect((await set('pending')).respondedAt).toBeNull();
  });
});

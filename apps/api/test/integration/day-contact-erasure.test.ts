import type { DayContactListDto } from '@wp/core/contracts/day-contacts';
import type { AddedGuestDto, GuestRemovalImpact, HouseholdDto } from '@wp/core/contracts/guests';
import type { PublicRoleTimelineDto, TimelineShareDto } from '@wp/core/contracts/timeline';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { DeletionJournal, JOURNAL_KEY } from '../../src/modules/privacy/journal.js';
import { Replay } from '../../src/modules/privacy/replay.js';
import { Retention } from '../../src/modules/privacy/retention.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import { buyFull } from './floor-fixtures.js';
import { reviewed } from './timeline-fixtures.js';
import { addHousehold, couple, ok, tokenOf, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'contact-erasure@example.test');
});
// Role links close after the wedding (2030). Earlier than any real start of this run, so the
// session made in beforeAll stays valid.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => t.close());

const family = () =>
  addHousehold(f, {
    name: 'Family',
    phone: '+380670012398',
    guests: [{ firstName: 'First' }, { firstName: 'Second' }, { firstName: 'Third' }],
  });
const guestCopy = (guestId: string, name: string) => ({
  name,
  requestId: crypto.randomUUID(),
  source: 'guest',
  phoneE164: '+380670012398',
  role: 'parent',
  guestId,
  privateNote: 'Private copy',
});
const copy = async (guestId: string) => {
  const { firstName } = await t.db.guest.findUniqueOrThrow({ where: { id: guestId } });
  const { id } = await ok(
    f.client.post<{ id: string }>(`${f.base}/timeline/contacts`, guestCopy(guestId, firstName)),
    201,
  );
  return t.db.dayContact.findUniqueOrThrow({ where: { id } });
};
const present = (id: string) => t.db.dayContact.count({ where: { id } });
const removed = async (ids: string[]) => {
  expect(await t.db.dayContact.count({ where: { id: { in: ids } } })).toBe(0);
  const records = await t.db.deletionRequest.findMany({
    select: { dayContactId: true },
    where: {
      weddingId: f.weddingId,
      kind: 'day_contact',
      dayContactId: { in: ids },
      executedAt: { not: null },
    },
  });
  expect(records.map((row) => row.dayContactId).sort()).toEqual([...ids].sort());
};

it('identifies each added guest even with another new guest already present', async () => {
  const h = await family();
  const add = (firstName: string) =>
    ok(f.client.post<AddedGuestDto>(`${f.base}/households/${h.id}/guests`, { firstName }), 201);
  const other = await add('Other');
  const mine = await add('Mine');
  expect(mine.guests.find((g) => g.id === mine.createdGuestId)?.firstName).toBe('Mine');
  expect(mine.createdGuestId).not.toBe(other.createdGuestId);
  expect(mine.guests.find((g) => g.id === other.createdGuestId)?.firstName).toBe('Other');
});

it('warns for contacts alone and restores only the guest, even after replay', async () => {
  const h = await family();
  const guestId = h.guests[0]!.id;
  const firstBody = guestCopy(guestId, h.guests[0]!.firstName);
  const postFirst = () => f.client.post<{ id: string }>(f.base + '/timeline/contacts', firstBody);
  const created = await ok(postFirst(), 201);
  expect(await ok(postFirst(), 201)).toEqual(created);
  const first = await t.db.dayContact.findUniqueOrThrow({ where: { id: created.id } });
  const second = await copy(guestId);
  await buyFull(t, f.weddingId, f.userId);
  const contacts = f.base + '/timeline/contacts';
  const shares = f.base + '/timeline/shares';
  const other = await ok(
    f.client.post<{ id: string }>(contacts, {
      requestId: crypto.randomUUID(),
      source: 'manual',
      name: 'Kept host',
      role: 'host',
    }),
    201,
  );
  const draft = {
    label: 'Family',
    role: 'other',
    blocks: ['contacts'],
    contactIds: [first.id, other.id],
  };
  const link = await ok(
    f.client.post<TimelineShareDto>(shares, await reviewed(f.client, shares, draft)),
    201,
  );
  const open = () =>
    ok(t.client().get<PublicRoleTimelineDto>('/public/timeline-shares/' + tokenOf(link.url!)));
  expect((await open()).contacts).toMatchObject([
    { name: 'First', phoneE164: first.phoneE164 },
    { name: 'Kept host' },
  ]);
  const checkPublic = async () => {
    const view = await open();
    expect(view.contacts).toMatchObject([{ name: 'Kept host' }]);
    expect(JSON.stringify(view)).not.toMatch(/First|380670012398/);
    expect(await t.db.timelineShareContact.count({ where: { shareId: link.id } })).toBe(1);
  };
  const retry = async () => {
    const result = await postFirst();
    expect([result.status, errorCode(result)]).toEqual([409, 'stale_version']);
    expect(await present(first.id)).toBe(0);
  };
  const item = await t.db.timelineItem.create({
    data: {
      weddingId: f.weddingId,
      eventId: f.events.banquet,
      startTime: '15:00',
      title: 'Welcome',
      responsible: 'Keep',
      responsibleContactId: first.id,
    },
  });
  const path = `${f.base}/guests/${guestId}`;
  expect((await f.client.request('DELETE', path)).body).toMatchObject({
    error: {
      code: 'confirmation_required',
      details: { seats: 0, dietaryNotes: 0, dayContacts: 2 },
    },
  });
  expect(await present(first.id)).toBe(1);
  expect(errorCode(await f.client.request('DELETE', `${path}?confirm=true`))).toBe(
    'confirmation_required',
  );
  await ok(f.client.request('DELETE', `${path}?confirm=true&confirmedDayContacts=2`), 204);
  await removed([first.id, second.id]);
  await checkPublic();
  expect(await t.db.deletionRequest.count({ where: { kind: 'guest', guestId } })).toBe(0);
  expect(
    errorCode(
      await f.client.post(`${f.base}/timeline/contacts`, {
        requestId: crypto.randomUUID(),
        source: 'guest',
        name: 'First',
        phoneE164: '+380670012398',
        role: 'other',
        guestId,
      }),
    ),
  ).toBe('not_found');
  const picker = await ok(
    f.client.get<{ id: string }[]>(`${f.base}/timeline/contacts/sources/guests`),
  );
  expect(picker.map((g) => g.id)).not.toContain(guestId);
  await ok(f.client.post(`${path}/restore`));
  await removed([first.id, second.id]);
  await retry();
  await checkPublic();
  expect(await t.db.timelineItem.findUnique({ where: { id: item.id } })).toMatchObject({
    responsibleContactId: null,
    responsible: 'Keep',
  });
  const fresh = await copy(guestId);
  await t.app.get(DeletionJournal).sync();
  await t.db.deletionRequest.deleteMany({ where: { dayContactId: { in: [first.id, second.id] } } });
  await t.db.dayContact.createMany({ data: [first, second] });
  await t.db.timelineShareContact.create({ data: { shareId: link.id, contactId: first.id } });
  for (let i = 0; i < 2; i++) {
    await t.app.get(Replay).run();
    await retry();
    await checkPublic();
    expect(await present(fresh.id)).toBe(1);
    await removed([first.id, second.id]);
  }
});

it('confirms one combined impact for exactly the selected people, then handles whole household removal and undo', async () => {
  const h = await family();
  const ids = h.guests.map((g) => g.id);
  const copies = await Promise.all(ids.map(copy));
  const bulk = (action: string, confirm = false) =>
    f.client.post(`${f.base}/guests/bulk`, {
      action,
      guestIds: ids.slice(0, 2),
      confirm,
      confirmedDayContacts: confirm ? 2 : undefined,
      confirmedGuestIds: confirm ? ids.slice(0, 2) : undefined,
    });
  expect((await bulk('delete')).body).toMatchObject({
    error: { code: 'confirmation_required', details: { dayContacts: 2 } },
  });
  expect(await ok(bulk('delete', true))).toEqual({ guests: 2, households: 0 });
  await removed(copies.slice(0, 2).map((c) => c.id));
  expect(await present(copies[2]!.id)).toBe(1);
  await ok(bulk('restore'));
  const other = await copy(ids[0]!);
  const path = `${f.base}/households/${h.id}`;
  expect((await f.client.request('DELETE', path)).body).toMatchObject({
    error: { code: 'confirmation_required', details: { dayContacts: 2 } },
  });
  await ok(
    f.client.request(
      'DELETE',
      `${path}?confirm=true&confirmedDayContacts=2&confirmedGuestIds=${ids.join(',')}`,
    ),
    204,
  );
  await ok(f.client.post(`${path}/restore`));
  await removed([...copies.map((c) => c.id), other.id]);
});

it.each(['household', 'bulk'])(
  'asks again when %s membership changes at the same contact count',
  async (kind) => {
    const h = await family();
    const leaving = h.guests[2]!.id;
    const original = await copy(leaving);
    const remove = (impact?: GuestRemovalImpact) => {
      type Warning = { error: { details: GuestRemovalImpact } };
      if (kind === 'bulk') {
        return f.client.post<Warning>(`${f.base}/guests/bulk`, {
          action: 'delete',
          householdIds: [h.id],
          confirm: !!impact,
          confirmedDayContacts: impact?.dayContacts,
          confirmedGuestIds: impact?.guestIds,
        });
      }
      const query = impact
        ? `?confirm=true&confirmedDayContacts=${impact.dayContacts}&confirmedGuestIds=${impact.guestIds!.join(',')}`
        : '';
      return f.client.request<Warning>('DELETE', `${f.base}/households/${h.id}${query}`);
    };
    const initial = await remove();
    expect(errorCode(initial)).toBe('confirmation_required');
    const before = initial.body.error.details;
    expect(before.guestIds).toEqual(h.guests.map((g) => g.id));
    expect(before.dayContacts).toBe(1);
    await ok(
      f.client.request('DELETE', `${f.base}/guests/${leaving}?confirm=true&confirmedDayContacts=1`),
      204,
    );
    await removed([original.id]);
    const updated = await ok(
      f.client.post<HouseholdDto>(`${f.base}/households/${h.id}/guests`, { firstName: 'New' }),
      201,
    );
    const contact = await copy(updated.guests.find((g) => g.firstName === 'New')!.id);
    const changed = await remove(before);
    expect(errorCode(changed)).toBe('confirmation_required');
    expect(changed.body.error.details).toMatchObject({
      dayContacts: 1,
      guestNames: ['First', 'Second', 'New'],
    });
    expect(await present(contact.id)).toBe(1);
    expect(await remove(changed.body.error.details)).toHaveProperty(
      'status',
      kind === 'bulk' ? 200 : 204,
    );
    await removed([contact.id]);
  },
);

it('does not erase an additional contact after an explicit selection was confirmed', async () => {
  const h = await family();
  const guestIds = h.guests.slice(0, 2).map((g) => g.id);
  const first = await copy(guestIds[0]!);
  const remove = (confirmedDayContacts?: number) =>
    f.client.post(`${f.base}/guests/bulk`, {
      action: 'delete',
      guestIds,
      confirm: confirmedDayContacts !== undefined,
      confirmedGuestIds: guestIds,
      confirmedDayContacts,
    });
  expect((await remove()).body).toMatchObject({
    error: { code: 'confirmation_required', details: { dayContacts: 1 } },
  });
  const second = await copy(guestIds[1]!);
  expect((await remove(1)).body).toMatchObject({
    error: { code: 'confirmation_required', details: { dayContacts: 2 } },
  });
  expect(await present(first.id)).toBe(1);
  expect(await present(second.id)).toBe(1);
  await ok(remove(2));
  await removed([first.id, second.id]);
});

it('tells a retried creation of an erased contact apart from a changed source', async () => {
  const h = await family();
  const guestId = h.guests[0]!.id;
  const input = guestCopy(guestId, 'First');
  const path = `${f.base}/timeline/contacts`;
  const { id } = await ok(f.client.post<{ id: string }>(path, input), 201);
  await ok(f.client.request('DELETE', `${path}/${id}?version=0`), 204);
  expect((await f.client.post(path, input)).body).toEqual({
    error: expect.objectContaining({ code: 'stale_version', details: { erased: true } }),
  });
  const changed = await f.client.post(path, guestCopy(guestId, 'Renamed'));
  expect(errorCode(changed)).toBe('stale_version');
  expect(JSON.stringify(changed.body)).not.toContain('erased');
});

it('serializes a copy racing a removal and sweeps old deletions from earlier releases', async () => {
  const h = await family();
  const guestId = h.guests[0]!.id;
  const [created, deletion] = await Promise.all([
    f.client.post(`${f.base}/timeline/contacts`, {
      requestId: crypto.randomUUID(),
      source: 'guest',
      name: 'First',
      phoneE164: '+380670012398',
      role: 'parent',
      guestId,
    }),
    f.client.request('DELETE', `${f.base}/guests/${guestId}?confirm=true`),
  ]);
  if (created.status === 201) {
    expect(errorCode(deletion)).toBe('confirmation_required');
    expect(await t.db.dayContact.count({ where: { guestId } })).toBe(1);
    await ok(
      f.client.request('DELETE', `${f.base}/guests/${guestId}?confirm=true&confirmedDayContacts=1`),
      204,
    );
  } else {
    expect([created.status, deletion.status]).toEqual([404, 204]);
  }
  expect(await t.db.dayContact.count({ where: { guestId } })).toBe(0);
  const old = await copy(h.guests[1]!.id);
  const other = await family();
  const gone = await copy(other.guests[0]!.id);
  const deletedAt = new Date(Date.now() - 31 * 86_400_000);
  await t.db.guest.update({ where: { id: old.guestId! }, data: { deletedAt } });
  await t.db.household.update({ where: { id: other.id }, data: { deletedAt } });
  await t.app.get(Retention).run(new Date());
  await removed([old.id, gone.id]);
});

it('replays a mixed journal against a restored guest and copies, then an isolated detached copy, without new requests', async () => {
  const h = await family();
  const guestId = h.guests[0]!.id;
  const contact = await copy(guestId);
  const guest = await t.db.guest.findUniqueOrThrow({ where: { id: guestId } });
  const journal = t.app.get(DeletionJournal);
  const erase = `${f.base}/privacy/guests/${guestId}/erase`;
  expect((await f.client.post(erase, { confirm: true })).body).toMatchObject({
    error: { code: 'confirmation_required', details: { dayContacts: 1 } },
  });
  expect(await present(contact.id)).toBe(1);
  await ok(f.client.post(erase, { confirm: true, confirmedDayContacts: 1 }), 204);
  await removed([contact.id]);
  expect(await t.db.deletionRequest.count({ where: { kind: 'guest', guestId } })).toBe(1);
  await journal.sync();
  const entries = await journal.read();
  const other = await couple(t, 'other-erasure@example.test');
  const foreign = await t.db.dayContact.create({
    data: { weddingId: other.weddingId, role: 'host', name: 'Kept' },
  });
  const record = entries.find((e) => e.dayContactId === contact.id)!;
  const lines = [...entries, { ...record, id: 'foreign-test', dayContactId: foreign.id }]
    .map((entry) =>
      JSON.stringify(entry, (key, value: unknown) =>
        key === 'dayContactId' && entry.kind !== 'day_contact' ? undefined : value,
      ),
    )
    .join('\n');
  expect(lines).not.toMatch(/380670012398|Private copy|First/);
  await t.app
    .get<StorageProvider>(STORAGE)
    .put(JOURNAL_KEY, Buffer.from(lines), 'application/x-ndjson');
  await t.db.deletionRequest.deleteMany({});
  await t.db.guest.create({ data: guest });
  await t.db.dayContact.create({ data: contact });
  // An old guest erasure must also clear copies for which no individual id was recorded.
  const unrecorded = await copy(guestId);
  const replay = t.app.get(Replay);
  expect((await replay.run()).restored).toBe(entries.length + 1);
  expect(await t.db.guest.count({ where: { id: guestId } })).toBe(0);
  expect(await present(unrecorded.id)).toBe(0);
  expect(await present(contact.id)).toBe(0);
  await t.db.dayContact.create({ data: { ...contact, guestId: null } });
  for (let i = 0; i < 2; i++) {
    expect((await replay.run()).restored).toBe(0);
    expect(await present(contact.id)).toBe(0);
    expect(await present(foreign.id)).toBe(1);
    expect(await t.db.deletionRequest.count()).toBe(entries.length + 1);
    expect(await journal.read()).toHaveLength(entries.length + 1);
  }
  const visible = await ok(f.client.get<DayContactListDto>(`${f.base}/timeline/contacts`));
  expect(visible.contacts.map((c) => c.id)).not.toContain(foreign.id);
});

it('replays a guest erasure twice when only a stale copy remains in the wedding', async () => {
  const { weddingId } = f;
  // The FK cascades on physical deletion. An id in another wedding keeps the FK intact
  // while the restored wedding has no such guest and no day_contact journal entry.
  const other = await couple(t, 'missing-guest@example.test');
  const household = await addHousehold(other, { guests: [{ firstName: 'Other' }] });
  const guestId = household.guests[0]!.id;
  const stale = await t.db.dayContact.create({
    data: { weddingId, guestId, name: 'Stale copy', role: 'parent' },
  });
  const at = new Date();
  await t.db.deletionRequest.create({
    data: { kind: 'guest', weddingId, guestId, executeAt: at, executedAt: at },
  });
  const count = await t.db.deletionRequest.count();
  expect(await t.db.guest.count({ where: { weddingId, id: guestId } })).toBe(0);
  expect(await present(stale.id)).toBe(1);
  for (let i = 0; i < 2; i++) {
    await t.app.get(Replay).run();
    expect(await present(stale.id)).toBe(0);
    expect(await t.db.guest.count({ where: { weddingId: other.weddingId, id: guestId } })).toBe(1);
    expect(await t.db.deletionRequest.count()).toBe(count);
  }
});

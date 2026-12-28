import type { DayContactListDto } from '@wp/core/contracts/day-contacts';
import type { TimelineDto } from '@wp/core/contracts/timeline';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ActivityLog } from '../../src/infra/activity-log.js';
import { DeletionJournal } from '../../src/modules/privacy/journal.js';
import { addHousehold, couple, ok, type Fixture } from './fixtures.js';
import { buyFull } from './floor-fixtures.js';
import { errorCode, startTestApp, type Client, type Reply, type TestApp } from './harness.js';
import { person } from './studio-fixtures.js';

let t: TestApp;
let free: Fixture;
let full: Fixture;
let log = '';
beforeAll(async () => {
  t = await startTestApp({
    env: { LOG_LEVEL: 'info' },
    log: (line) => {
      log += line;
    },
  });
});
beforeEach(async () => {
  log = '';
  free = await couple(t, `free-${crypto.randomUUID()}@example.test`);
  full = await couple(t, `full-${crypto.randomUUID()}@example.test`);
  await buyFull(t, full.weddingId, full.userId);
});
afterAll(() => t.close());

const base = (f: Fixture) => `${f.base}/timeline/contacts`;
function denied(reply: Reply) {
  expect(reply.status).toBe(403);
  return errorCode(reply);
}
const manual = { source: 'manual', name: 'Private contact', role: 'parent' };
const create = async (f: Fixture, data: object, client = f.client) =>
  (await ok(client.post<{ id: string }>(base(f), { ...data, requestId: crypto.randomUUID() }), 201))
    .id;
const list = (f: Fixture, client = f.client) => ok(client.get<DayContactListDto>(base(f)));
const get = async (f: Fixture, id: string) => (await list(f)).contacts.find((c) => c.id === id)!;
const del = (client: Client, path: string, version: number) =>
  client.request('DELETE', `${path}?version=${version}`);

async function helper(sections: string[]) {
  const who = await person(t, 'contact-helper');
  await t.db.weddingMember.create({
    data: { weddingId: free.weddingId, userId: who.userId, role: 'helper', sections },
  });
  return who.client;
}

it('allows free CRUD, rejects stale writes and keeps phone values out of errors and logs', async () => {
  const { client } = free;
  const phone = '+380 (67) 001-39-45';
  const phoneE164 = '+380670013945';
  const id = await create(free, { ...manual, phone, privateNote: 'Private sentinel' });
  const path = `${base(free)}/${id}`;
  expect(await list(free)).toMatchObject({
    limit: 200,
    canWrite: true,
    canCopyGuests: true,
    canCopyVendors: true,
    contacts: [{ id, phoneE164, version: 0, privateNote: 'Private sentinel' }],
  });
  await ok(client.patch(path, { version: 0, name: 'Updated', phone: null }), 204);
  expect(await get(free, id)).toMatchObject({ name: 'Updated', version: 1, phoneE164: null });
  const invalid = await client.post(base(free), {
    requestId: crypto.randomUUID(),
    ...manual,
    phone: `tel:${phone}`,
  });
  expect(errorCode(invalid)).toBe('validation_failed');
  const stale = await client.patch(path, { version: 0, phone });
  expect(errorCode(stale)).toBe('stale_version');
  expect(errorCode(await del(client, path, 0))).toBe('stale_version');
  expect(errorCode(await client.request('DELETE', path))).toBe('validation_failed');
  await ok(del(client, path, 1), 204);
  expect((await list(free)).contacts).toEqual([]);
  const activity = await t.db.activityLog.findMany({
    where: { entityId: id },
    orderBy: { createdAt: 'asc' },
  });
  expect(activity.map((row) => row.meta)).toEqual([
    { source: 'manual' },
    { fields: ['name', 'phone'] },
    null,
  ]);
  const journal = t.app.get(DeletionJournal);
  await journal.sync();
  const stored = (await journal.read()).filter((row) => row.weddingId === free.weddingId);
  expect(stored).toMatchObject([
    { kind: 'day_contact', dayContactId: id, weddingId: free.weddingId },
  ]);
  const fail = Object.assign(new Error(`Invalid row: ${phone} ${phoneE164}`), {
    severity: 'ERROR',
    code: '23514',
  });
  const spy = vi.spyOn(t.app.get(ActivityLog), 'record').mockRejectedValueOnce(fail);
  const failed = await client.post(base(free), {
    requestId: crypto.randomUUID(),
    ...manual,
    phone,
  });
  spy.mockRestore();
  expect(errorCode(failed)).toBe('internal_error');
  expect((await list(free)).contacts).toEqual([]);
  expect(log).toContain('/timeline/contacts');
  expect(log).toContain('Database error');
  const traces = log + JSON.stringify([invalid.body, stale.body, failed.body, activity, stored]);
  for (const value of [phone, phoneE164, manual.name, 'Private sentinel'])
    expect(traces).not.toContain(value);
});

it('limits source discovery, copying, source ids and phone hints to the permitted sections', async () => {
  const path = base(free);
  const h = await addHousehold(free, {
    phone: '+380670013901',
    guests: [{ firstName: 'First', lastName: 'Last' }],
  });
  const guestId = h.guests[0]!.id;
  const { id: vendorId } = await t.db.vendor.create({
    data: { weddingId: free.weddingId, name: 'Venue', phone: '+380670013902', note: 'Hidden' },
  });
  const guest = {
    requestId: crypto.randomUUID(),
    role: 'parent',
    source: 'guest',
    name: 'First Last',
    guestId,
    phoneE164: h.phoneE164,
  };
  const vendor = {
    requestId: crypto.randomUUID(),
    role: 'venue',
    source: 'vendor',
    name: 'Venue',
    sourceCompany: null,
    vendorId,
    phoneE164: '+380670013902',
  };
  const vendorContact = await create(free, vendor);
  await t.db.vendor.update({ where: { id: vendorId }, data: { phone: '+380670013903' } });
  const timeline = await helper(['timeline']);
  const both = await helper(['timeline', 'guests']);
  const guests = await helper(['guests']);
  expect(denied(await guests.get(path))).toBe('forbidden');
  expect(denied(await guests.post(path, guest))).toBe('forbidden');
  expect(denied(await guests.get(`${path}/sources/guests`))).toBe('forbidden');
  expect((await (await person(t, 'stranger')).client.get(path)).status).toBe(404);
  expect(await ok(both.get(`${path}/sources/guests`))).toEqual([
    { id: guestId, name: 'First Last', phoneE164: h.phoneE164 },
  ]);
  const stale = await both.post(path, { ...guest, phoneE164: '+380670013909' });
  expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
  expect(JSON.stringify(stale.body) + log).not.toMatch(/38067001390[19]/);
  expect(await t.db.dayContact.count({ where: { guestId } })).toBe(0);
  const copied = await create(free, guest, both);
  expect((await list(free, both)).contacts.find((c) => c.id === copied)).toMatchObject({
    guestId,
    name: 'First Last',
    phoneE164: h.phoneE164,
  });
  expect(denied(await timeline.get(`${path}/sources/guests`))).toBe('forbidden');
  expect(denied(await timeline.post(path, guest))).toBe('forbidden');
  expect(denied(await timeline.post(path, { ...guest, guestId: 'made-up' }))).toBe('forbidden');
  for (const client of [timeline, both]) {
    expect(denied(await client.get(`${path}/sources/vendors`))).toBe('forbidden');
    expect(denied(await client.post(path, vendor))).toBe('forbidden');
    expect(
      denied(
        await client.post(`${path}/${vendorContact}/refresh-vendor-phone`, {
          version: 0,
          phoneE164: null,
          vendorUpdatedAt: new Date().toISOString(),
        }),
      ),
    ).toBe('forbidden');
  }
  const visible = await list(free, timeline);
  expect(visible).toMatchObject({ canWrite: true, canCopyGuests: false, canCopyVendors: false });
  expect(visible.contacts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: copied, name: guest.name, phoneE164: guest.phoneE164 }),
      expect.objectContaining({
        id: vendorContact,
        name: vendor.name,
        phoneE164: vendor.phoneE164,
      }),
    ]),
  );
  expect(JSON.stringify(visible)).not.toContain(guestId);
  expect(JSON.stringify(visible)).not.toContain(vendorId);
  expect(JSON.stringify(visible)).not.toMatch(
    /guestId|vendorId|vendorPhoneChange|sourcePhone|380670013903/,
  );
  const own = await create(free, manual, timeline);
  await ok(timeline.patch(`${path}/${own}`, { version: 0, role: 'bride' }), 204);
  await ok(del(timeline, `${path}/${own}`, 1), 204);
  expect(
    denied(
      await free.client.post(`${free.base}/timeline/items`, {
        eventId: free.events.ceremony,
        title: 'Entry',
        startTime: '12:00',
        responsibleContactId: copied,
      }),
    ),
  ).toBe('feature_unavailable');
  expect(
    denied(
      await free.client.patch(`${free.base}/timeline/items/item`, { responsibleContactId: null }),
    ),
  ).toBe('feature_unavailable');
});

it('scopes every nested id and accepts assignments across events without changing free text', async () => {
  const { client, events } = full;
  const foreign = await create(free, manual);
  const guestId = (await addHousehold(free, { guests: [{ firstName: 'Guest' }] })).guests[0]!.id;
  const vendor = await t.db.vendor.create({ data: { weddingId: free.weddingId, name: 'Other' } });
  for (const input of [
    { ...manual, eventId: free.events.ceremony },
    { source: 'guest', name: 'Guest', guestId, phoneE164: null, role: 'parent' },
    {
      source: 'vendor',
      name: 'Other',
      sourceCompany: null,
      vendorId: vendor.id,
      phoneE164: null,
      role: 'venue',
    },
  ]) {
    expect(
      errorCode(await client.post(base(full), { ...input, requestId: crypto.randomUUID() })),
    ).toBe('not_found');
  }
  expect((await list(full)).contacts).toEqual([]);
  expect(errorCode(await client.patch(`${base(full)}/${foreign}`, { version: 0, name: 'x' }))).toBe(
    'not_found',
  );
  expect(errorCode(await del(client, `${base(full)}/${foreign}`, 0))).toBe('not_found');
  const contact = await create(full, { ...manual, eventId: events.banquet });
  const path = `${base(full)}/${contact}`;
  expect(errorCode(await client.patch(path, { version: 0, eventId: free.events.ceremony }))).toBe(
    'not_found',
  );
  const items = `${full.base}/timeline/items`;
  const item = {
    eventId: events.ceremony,
    title: 'Start',
    startTime: '12:00',
    durationMin: 30,
    responsible: 'Independent',
  };
  expect(errorCode(await client.post(items, { ...item, responsibleContactId: foreign }))).toBe(
    'not_found',
  );
  const added = await ok(
    client.post<{ id: string }>(items, { ...item, responsibleContactId: contact }),
    201,
  );
  expect(
    errorCode(await client.patch(`${items}/${added.id}`, { responsibleContactId: foreign })),
  ).toBe('not_found');
  await ok(
    client.post(items, { ...item, responsible: 'Other', responsibleContactId: contact }),
    201,
  );
  await ok(client.patch(path, { version: 0, eventId: events.afterparty }), 204);
  const read = async () =>
    (await ok(client.get<TimelineDto>(`${full.base}/timeline`))).events.find(
      (e) => e.id === events.ceremony,
    )!;
  expect((await read()).overlaps[0]?.sameResponsible).toBe(true);
  await ok(client.patch(`${items}/${added.id}`, { responsibleContactId: null }), 204);
  expect((await read()).overlaps[0]?.sameResponsible).toBe(false);
  await ok(client.patch(`${items}/${added.id}`, { responsibleContactId: contact }), 204);
  await ok(del(client, path, 1), 204);
  expect((await read()).items.find((i) => i.id === added.id)).toMatchObject({
    responsible: 'Independent',
    responsibleContact: null,
  });
  expect((await read()).overlaps[0]?.sameResponsible).toBe(false);
});

it('invalidates an open editor when the linked event is removed', async () => {
  const { client, events } = full;
  const eventId = events.ceremony;
  const id = await create(full, { ...manual, eventId });
  const unrelated = await create(full, { ...manual, eventId: events.banquet });
  await ok(client.request('DELETE', full.base + '/events/' + eventId), 204);
  expect(await get(full, id)).toMatchObject({ eventId: null, version: 1 });
  expect(await get(full, unrelated)).toMatchObject({ eventId: events.banquet, version: 0 });
  const stale = await client.patch(base(full) + '/' + id, { version: 0, eventId });
  expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
});

it('compares the vendor baseline separately from edits and refreshes only the current versions', async () => {
  const { client } = full;
  const vendors = `${full.base}/budget/vendors`;
  const { id: vendorId } = await ok(
    client.post<{ id: string }>(vendors, {
      name: 'Music',
      contactName: 'Host',
      phone: '+380 67 001 39 40',
      note: 'Do not copy',
    }),
    201,
  );
  const vendor = `${vendors}/${vendorId}`;
  const change = (phone: string | null) => ok(client.patch(vendor, { phone }), 204);
  const data = {
    requestId: crypto.randomUUID(),
    source: 'vendor',
    name: 'Host',
    sourceCompany: 'Music',
    vendorId,
    role: 'music',
    phoneE164: '+380670013940',
  };
  const id = await create(full, data);
  const path = `${base(full)}/${id}`;
  const refresh = (version: number, hint: { vendorUpdatedAt: string; phoneE164: string | null }) =>
    client.post(`${path}/refresh-vendor-phone`, {
      version,
      vendorUpdatedAt: hint.vendorUpdatedAt,
      phoneE164: hint.phoneE164,
    });
  const read = () => get(full, id);
  expect(await read()).toMatchObject({
    name: 'Host',
    company: 'Music',
    vendorId,
    phoneE164: '+380670013940',
  });
  expect(JSON.stringify(await read())).not.toMatch(/sourcePhone|Do not copy/);
  const baseline = async () =>
    (await t.db.dayContact.findUniqueOrThrow({ where: { id } })).sourcePhone;
  expect(await baseline()).toBe('+380670013940');
  await ok(client.patch(path, { version: 0, phone: '+380670013941' }), 204);
  await change('(067) 001-39-40');
  expect((await read()).vendorPhoneChange).toBeUndefined();
  await change('+380\u00a067\u202f001‑39–40');
  expect((await read()).vendorPhoneChange).toBeUndefined();
  await change('+380670013941');
  expect((await read()).vendorPhoneChange).toBeUndefined();
  await change('+380670013942');
  const hint = (await read()).vendorPhoneChange!;
  t.config.features.budget = false;
  try {
    expect((await list(full)).canCopyVendors).toBe(false);
    expect(await read()).not.toHaveProperty('vendorId');
    expect(await read()).not.toHaveProperty('vendorPhoneChange');
    expect((await client.get(`${base(full)}/sources/vendors`)).status).toBe(404);
    expect((await client.post(base(full), data)).status).toBe(404);
    expect((await refresh(1, hint)).status).toBe(404);
  } finally {
    t.config.features.budget = true;
  }
  expect(hint).toMatchObject({ valid: true, phoneE164: '+380670013942' });
  expect((await read()).phoneE164).toBe('+380670013941');
  expect(errorCode(await refresh(0, hint))).toBe('stale_version');
  for (const phoneE164 of [null, '+380670013999']) {
    const stale = await refresh(1, { ...hint, phoneE164 });
    expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
    expect(await read()).toMatchObject({ version: 1, phoneE164: '+380670013941' });
  }
  await change('+380 67 001 39 43');
  expect(errorCode(await refresh(1, hint))).toBe('stale_version');
  await ok(refresh(1, (await read()).vendorPhoneChange!), 204);
  expect(await read()).toMatchObject({ version: 2, phoneE164: '+380670013943' });
  expect((await read()).vendorPhoneChange).toBeUndefined();
  expect(await t.db.dayContact.findUnique({ where: { id } })).toMatchObject({
    sourcePhone: '+380670013943',
  });
  await change('+380670013943 ext. 1');
  expect(await ok(client.get(`${base(full)}/sources/vendors`))).toEqual([
    { id: vendorId, name: 'Host', company: 'Music', phoneE164: null, valid: false },
  ]);
  const empty = await create(full, { ...data, phoneE164: null });
  expect((await get(full, empty)).phoneE164).toBeNull();
  const unusable = (await read()).vendorPhoneChange!;
  expect(unusable).toMatchObject({ valid: false, phoneE164: null });
  await ok(refresh(2, unusable), 204);
  expect(await baseline()).toBeNull();
  await change(null);
  expect((await read()).vendorPhoneChange).toBeUndefined();
  expect((await read()).phoneE164).toBeNull();
  await change('+380670013944');
  // The picker still shows the unusable number, but the vendor was just updated.
  const stale = await client.post(base(full), { ...data, phoneE164: null });
  expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
  expect(JSON.stringify(stale.body)).not.toContain('380670013944');
  await ok(refresh(3, (await read()).vendorPhoneChange!), 204);
  await ok(client.request('DELETE', vendor), 204);
  expect(await t.db.dayContact.findUnique({ where: { id } })).toMatchObject({
    vendorId: null,
    sourcePhone: null,
    name: 'Host',
    phoneE164: '+380670013944',
  });
  expect(await read()).not.toHaveProperty('vendorId');
  expect(
    JSON.stringify(await t.db.activityLog.findMany({ where: { entityId: id } })) + log,
  ).not.toMatch(/38067001394|67 001 39 40/);
});

it('serializes the last slot and makes an archived list read-only', async () => {
  const f = await couple(t, 'limit@example.test');
  await t.db.dayContact.createMany({
    data: Array.from({ length: 199 }, (_, i) => ({
      weddingId: f.weddingId,
      role: 'other' as const,
      name: String(i),
    })),
  });
  const replies = await Promise.all(
    [1, 2].map(() => f.client.post(base(f), { ...manual, requestId: crypto.randomUUID() })),
  );
  expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(errorCode(replies.find((r) => r.status === 409)!)).toBe('limit_reached');
  expect((await list(f)).contacts).toHaveLength(200);
  await t.db.wedding.update({ where: { id: f.weddingId }, data: { date: new Date('2020-01-01') } });
  expect(await list(f)).toMatchObject({
    canWrite: false,
    canCopyGuests: false,
    canCopyVendors: false,
  });
  expect(denied(await f.client.post(base(f), { ...manual, requestId: crypto.randomUUID() }))).toBe(
    'read_only',
  );
});

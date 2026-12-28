import type { DayContactListDto } from '@wp/core/contracts/day-contacts';
import type { SharePreviewDto, TimelineShareDto } from '@wp/core/contracts/timeline';
import { hashToken } from '@wp/core/tokens';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { weddingData } from '../../src/modules/privacy/export-data.js';
import { ok, tokenOf } from './fixtures.js';
import { addEvent, createScene, type Scene } from './floor-fixtures.js';
import { errorCode, startTestApp, type Client, type TestApp } from './harness.js';
import { reviewed } from './timeline-fixtures.js';
import { lapse, person, studio, studioWedding } from './studio-fixtures.js';

let t: TestApp;
let log = '';
beforeAll(async () => {
  t = await startTestApp({
    env: { LOG_LEVEL: 'info' },
    log: (line) => {
      log += line;
    },
  });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2029-06-15T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => t.close());

const base = (weddingId: string) => `/weddings/${weddingId}/timeline`;
const path = (weddingId: string) => base(weddingId) + '/shares';
const simple = { label: 'Plan', role: 'other', blocks: ['timeline'] };
const draft = { ...simple, contactIds: [] };
const input = { ...draft, fingerprint: 'a'.repeat(64), requestId: crypto.randomUUID() };
const create = async (s: Scene, data: object = draft) =>
  ok(
    s.client.post<TimelineShareDto>(
      path(s.weddingId),
      await reviewed(s.client, path(s.weddingId), data),
    ),
    201,
  );
const list = (s: Scene) => ok(s.client.get<TimelineShareDto[]>(path(s.weddingId)));
const open = (share: TimelineShareDto) =>
  t.client().get(`/public/timeline-shares/${tokenOf(share.url!)}`);
const revoke = (s: Scene, share: TimelineShareDto) =>
  ok(s.client.request('DELETE', path(s.weddingId) + '/' + share.id), 204);
const gone = async (share: TimelineShareDto, code = 'token_invalid') => {
  const reply = await open(share);
  expect(reply.status).toBe(410);
  expect(reply.body).toEqual({ error: { code, message: code } });
  expect(reply.headers.get('cache-control')).toContain('no-store');
  expect(reply.headers.get('x-robots-tag')).toContain('noindex');
};
const addContact = async (s: Scene) =>
  t.db.dayContact.create({
    data: {
      weddingId: s.weddingId,
      eventId: s.eventId,
      name: 'Live contact',
      role: 'other',
      phoneE164: '+380670013945',
      arrivalTime: '11:15',
    },
  });
const contacts = (s: Scene) => base(s.weddingId) + '/contacts';
const shared = async (s: Scene) =>
  (await ok(s.client.get<DayContactListDto>(contacts(s)))).contacts[0]!.inActiveShare;
async function helper(s: Scene, sections: string[]) {
  const who = await person(t, 'share-helper');
  await t.db.weddingMember.create({
    data: { weddingId: s.weddingId, userId: who.userId, role: 'helper', sections },
  });
  return who.client;
}
async function denied(client: Client, url: string, reason: string) {
  const status = reason === 'not_found' ? 404 : 403;
  for (const reply of [await client.post(url + '/preview', draft), await client.post(url, input)]) {
    expect([reply.status, errorCode(reply)]).toEqual([status, reason]);
  }
}

it('closes only the affected scope when the expiry exceeds the local date range', async () => {
  const s = await createScene(t);
  const { id } = await addContact(s);
  const all = await create(s, { ...simple, blocks: ['contacts'], contactIds: [id] });
  const scoped = await create(s, { ...draft, eventId: s.eventId });
  const extra = await addEvent(t, s.weddingId);
  await t.db.event.update({ where: { id: extra }, data: { date: new Date('9999-12-31') } });
  expect(await list(s)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: all.id, status: 'unavailable', expiresAt: null, url: null }),
      expect.objectContaining({ id: scoped.id, status: 'active', url: scoped.url }),
    ]),
  );
  expect(await shared(s)).toBe(true);
  await gone(all);
  expect((await open(scoped)).status).toBe(200);
});

it('rejects legacy writes, invalid block choices and mismatched database configurations', async () => {
  const s = await createScene(t);
  const url = path(s.weddingId);
  for (const body of [
    { label: 'Legacy' },
    { ...input, role: null },
    { ...input, blocks: [] },
    { ...input, blocks: ['contacts'] },
    { ...input, contactIds: ['a'] },
  ]) {
    const reply = await s.client.post(url, body);
    expect([reply.status, errorCode(reply)]).toEqual([400, 'validation_failed']);
  }
  expect(errorCode(await s.client.post(url + '/preview', { ...draft, blocks: [] }))).toBe(
    'validation_failed',
  );
  const row = { weddingId: s.weddingId, label: 'old', tokenHash: 'old-link', keyVersion: 1 };
  await expect(t.db.timelineShare.create({ data: { ...row, role: 'host' } })).rejects.toThrow();
  await expect(
    t.db.timelineShare.create({ data: { ...row, blocks: ['timeline'] } }),
  ).rejects.toThrow();
  const legacy = await t.db.timelineShare.create({ data: row });
  expect(legacy).toMatchObject({ role: null, blocks: [] });
  expect(await list(s)).toMatchObject([
    { role: null, blocks: null, expiresAt: null, contactCount: 0 },
  ]);
});

it('refuses to resolve a role selection through the legacy hash or vice versa', async () => {
  const s = await createScene(t);
  const link = await create(s);
  const token = tokenOf(link.url!);
  await t.db.timelineShare.update({
    where: { id: link.id },
    data: { tokenHash: hashToken(token) },
  });
  await gone(link);
  await t.db.timelineShare.update({
    where: { id: link.id },
    data: { role: null, blocks: [], tokenHash: hashToken('timeline-role:' + token) },
  });
  await gone(link);
});

it('checks foreign IDs without writing a partial selection or revealing another wedding', async () => {
  const s = await createScene(t);
  const foreign = await createScene(t);
  const url = path(s.weddingId);
  const ids = [(await addContact(s)).id, (await addContact(foreign)).id];
  const both = { ...simple, blocks: ['contacts'] };
  const local = await reviewed(s.client, url, {
    ...both,
    contactIds: [ids[0]],
    eventId: s.eventId,
  });
  expect(errorCode(await s.client.post(url + '/preview', { ...both, contactIds: ids }))).toBe(
    'not_found',
  );
  for (const contactIds of [[ids[1]], ids]) {
    const reply = await s.client.post(url, { ...local, contactIds });
    expect([reply.status, errorCode(reply)]).toEqual([409, 'stale_version']);
  }
  expect(
    errorCode(await s.client.post(url + '/preview', { ...draft, eventId: foreign.eventId })),
  ).toBe('not_found');
  expect(errorCode(await s.client.post(url, { ...local, eventId: foreign.eventId }))).toBe(
    'stale_version',
  );
  const other = await create(foreign);
  expect((await s.client.request('DELETE', url + '/' + other.id)).status).toBe(404);
  expect((await open(other)).status).toBe(200);
  expect(await list(s)).toEqual([]);
  await ok(s.client.post(url, local), 201);
  expect(await list(s)).toMatchObject([{ contactCount: 1, eventId: s.eventId }]);
});

it('checks a second editor’s change and deletion between preview and creation', async () => {
  const s = await createScene(t);
  const url = path(s.weddingId);
  const writer = await helper(s, ['timeline']);
  const guestHelper = await helper(s, ['guests']);
  await denied(guestHelper, url, 'forbidden');
  expect((await guestHelper.get(url)).status).toBe(403);
  await denied((await person(t, 'share-stranger')).client, url, 'not_found');
  const { id } = await addContact(s);
  const selection = { ...simple, blocks: ['contacts'] };
  const preview = () =>
    ok(writer.post<SharePreviewDto>(url + '/preview', { ...selection, contactIds: [id] }));
  const save = (p: SharePreviewDto) =>
    writer.post<TimelineShareDto>(url, {
      ...selection,
      contactIds: [id],
      fingerprint: p.fingerprint,
      requestId: crypto.randomUUID(),
    });
  const first = await preview();
  expect(first.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(await shared(s)).toBe(false);
  expect(
    await t.db.activityLog.count({
      where: { weddingId: s.weddingId, entityType: 'timeline_share' },
    }),
  ).toBe(0);
  await ok(
    s.client.patch(contacts(s) + '/' + id, { version: 0, phone: '+380 (67) 001-39-46' }),
    204,
  );
  const stale = await save(first);
  expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
  expect(await list(s)).toEqual([]);
  const fresh = await preview();
  expect(fresh.fingerprint).not.toBe(first.fingerprint);
  const share = await ok(save(fresh), 201);
  expect(await shared(s)).toBe(true);
  const edit = await s.client.patch(contacts(s) + '/' + id, { version: 1, phone: '+380670013947' });
  expect([edit.status, errorCode(edit)]).toEqual([409, 'active_share_confirmation_required']);
  expect((await open(share)).body).toEqual(fresh.view);
  expect(await ok(writer.get(url))).toMatchObject([{ url: share.url }]);
  expect((await guestHelper.request('DELETE', url + '/' + share.id)).status).toBe(403);
  await ok(writer.request('DELETE', url + '/' + share.id), 204);
  expect(await shared(s)).toBe(false);
  await ok(s.client.request('DELETE', contacts(s) + '/' + id + '?version=1'), 204);
  expect(errorCode(await save(fresh))).toBe('stale_version');
  expect(await list(s)).toHaveLength(1);
  expect(log).toContain(url + '/preview');
  expect(log).toContain(contacts(s) + '/' + id);
  expect(log).not.toMatch(/Live contact|38067001394[56]|380 \(67\) 001-39-46/);
});

it('keeps selected contacts live across events and omits the last deleted contact', async () => {
  const s = await createScene(t);
  const { id } = await addContact(s);
  const eventId = await addEvent(t, s.weddingId);
  const selection = { ...simple, eventId, blocks: ['contacts'], contactIds: [id] };
  const only = await create(s, selection);
  const mixed = await create(s, {
    ...selection,
    blocks: ['contacts', 'timeline'],
  });
  await t.db.timelineItem.create({
    data: {
      weddingId: s.weddingId,
      eventId,
      startTime: '11:15',
      title: 'Welcome',
      responsibleContactId: id,
    },
  });
  await ok(
    s.client.patch(contacts(s) + '/' + id, {
      version: 0,
      name: 'Updated',
      confirmActiveShare: true,
    }),
    204,
  );
  const result = await open(mixed);
  expect(result.body).toMatchObject({
    contacts: [{ name: 'Updated' }],
    events: [{ items: [{ responsible: 'Updated' }] }],
  });
  expect(result.body).not.toHaveProperty('contacts.0.event');
  expect(result.body).not.toHaveProperty('contacts.0.arrivalTime');
  const remove = contacts(s) + '/' + id + '?version=1&confirmActiveShare=true';
  await ok(s.client.request('DELETE', remove), 204);
  await gone(only);
  const remaining = await open(mixed);
  expect(remaining.status).toBe(200);
  expect(remaining.body).not.toHaveProperty('contacts');
  expect(remaining.body).not.toHaveProperty('events.0.items.0.responsible');
  expect((await list(s)).find((row) => row.id === only.id)).toMatchObject({
    status: 'unavailable',
    url: null,
    contactCount: 0,
  });
  expect(await t.db.timelineShareContact.count({ where: { contactId: id } })).toBe(0);
});

it('recomputes expiry on event and zone changes, never revives a revoked link', async () => {
  const s = await createScene(t);
  const { weddingId, eventId } = s;
  const { id } = await addContact(s);
  const link = await create(s, {
    ...draft,
    blocks: ['contacts'],
    eventId,
    contactIds: [id],
  });
  const all = await create(s);
  const next = await addEvent(t, weddingId);
  const move = (date: string) =>
    t.db.event.update({ where: { id: eventId }, data: { date: new Date(date) } });
  await move('2020-06-15');
  await gone(link);
  expect(await shared(s)).toBe(true);
  expect((await open(all)).status).toBe(200);
  expect((await list(s)).find((row) => row.id === link.id)).toMatchObject({
    status: 'expired',
    url: null,
  });
  expect(errorCode(await s.client.post(path(weddingId), { ...input, eventId }))).toBe(
    'stale_version',
  );
  await t.db.wedding.update({ where: { id: weddingId }, data: { timezone: 'America/New_York' } });
  await move('2031-06-15');
  const preview = await ok(s.client.post<SharePreviewDto>(path(weddingId) + '/preview', draft));
  expect(preview.timezone).toBe('America/New_York');
  expect((await list(s)).map((row) => row.timezone)).toEqual(Array(2).fill(preview.timezone));
  expect(await shared(s)).toBe(true);
  expect((await open(link)).status).toBe(200);
  expect((await list(s)).map((row) => row.expiresAt)).toEqual(
    Array(2).fill('2031-06-18T04:00:00.000Z'),
  );
  await revoke(s, link);
  await revoke(s, link);
  await move('2032-06-15');
  await gone(link, 'link_revoked');
  await t.db.event.delete({ where: { id: eventId } });
  expect((await open(link)).status).toBe(404);
  await t.db.event.delete({ where: { id: next } });
  await gone(all);
  expect(await list(s)).toMatchObject([{ status: 'unavailable', expiresAt: null }]);
  expect(errorCode(await s.client.post(path(weddingId) + '/preview', draft))).toBe(
    'validation_failed',
  );
  expect(errorCode(await s.client.post(path(weddingId), input))).toBe('stale_version');
});

it('maintains the 20 unrevoked cap under concurrent creation and long history', async () => {
  const s = await createScene(t);
  const { weddingId, eventId } = s;
  const first = await create(s, { ...draft, eventId });
  await t.db.event.update({ where: { id: eventId }, data: { date: new Date('2020-01-01') } });
  await addEvent(t, weddingId);
  await t.db.timelineShare.createMany({
    data: Array.from({ length: 123 }, (_, i) => ({
      weddingId,
      label: 'Old',
      tokenHash: 'history-' + i,
      keyVersion: 1,
      revokedAt: i < 18 ? null : new Date(),
      createdAt: new Date(Date.now() + i + 1000),
    })),
  });
  const prepared = await reviewed(s.client, path(weddingId), draft);
  const attempts = await Promise.all(
    [1, 2].map(() =>
      s.client.post(path(weddingId), { ...prepared, requestId: crypto.randomUUID() }),
    ),
  );
  expect(attempts.map((r) => r.status).sort()).toEqual([201, 409]);
  expect(errorCode(attempts.find((r) => r.status === 409)!)).toBe('limit_reached');
  const current = (await list(s)).filter((row) => !row.revokedAt);
  expect(current).toHaveLength(20);
  expect(current.find((row) => row.id === first.id)?.status).toBe('expired');
  await revoke(s, first);
  await create(s);
});

it('keeps copying and revocation available on downgrade and hides URLs in archive', async () => {
  const free = await createScene(t, { full: false });
  await denied(free.client, path(free.weddingId), 'feature_unavailable');
  const s = await createScene(t);
  const { id } = await addContact(s);
  const [before] = (await ok(s.client.get<DayContactListDto>(contacts(s)))).contacts;
  expect(before!.inActiveShare).toBe(false);
  const link = await create(s, { ...simple, blocks: ['timeline', 'contacts'], contactIds: [id] });
  await t.db.payment.updateMany({
    where: { weddingId: s.weddingId },
    data: { status: 'refunded' },
  });
  await denied(s.client, path(s.weddingId), 'feature_unavailable');
  expect(await list(s)).toMatchObject([{ status: 'active', url: link.url, access: 'write' }]);
  const remove = contacts(s) + '/' + id + '?version=' + before!.version;
  const refused = await s.client.request('DELETE', remove + '&confirmActiveShare=false');
  expect([refused.status, errorCode(refused)]).toEqual([409, 'active_share_confirmation_required']);
  expect(await ok(open(link))).toMatchObject({ contacts: [{ name: 'Live contact' }] });
  await ok(s.client.request('DELETE', remove + '&confirmActiveShare=true'), 204);
  expect(await ok(open(link))).not.toHaveProperty('contacts');
  await revoke(s, link);
  await gone(link, 'link_revoked');
  const archived = await createScene(t);
  const reader = await helper(archived, ['timeline']);
  await create(archived);
  await t.db.wedding.update({
    where: { id: archived.weddingId },
    data: { date: new Date('2020-06-15') },
  });
  expect(await list(archived)).toMatchObject([{ url: null, access: 'revoke' }]);
  expect(await ok(reader.get(path(archived.weddingId)))).toMatchObject([
    { url: null, access: 'read' },
  ]);
  await denied(archived.client, path(archived.weddingId), 'read_only');
});

it('preserves studio branding and falls back on lapse', async () => {
  const owner = await studio(t);
  const weddingId = await studioWedding(owner, {
    events: [{ kind: 'banquet', startTime: '17:00' }],
  });
  const url = path(weddingId);
  const preview = await ok(owner.client.post<SharePreviewDto>(url + '/preview', draft));
  const share = await ok(
    owner.client.post<TimelineShareDto>(url, { ...input, fingerprint: preview.fingerprint }),
    201,
  );
  expect(preview.view.brand.source).toBe('studio');
  expect((await open(share)).body).toEqual(preview.view);
  await lapse(t, owner.studioId);
  expect((await open(share)).body).toMatchObject({ brand: { source: 'neutral' } });
  expect(await ok(owner.client.get(url))).toMatchObject([{ url: null }]);
  await denied(owner.client, url, 'read_only');
  await ok(owner.client.request('DELETE', url + '/' + share.id), 204);
  await gone(share, 'link_revoked');
});

it('serves a legacy token by hash after key retirement until revoked', async () => {
  const s = await createScene(t);
  await t.db.event.update({ where: { id: s.eventId }, data: { date: new Date('2001-01-01') } });
  const token = 'L'.repeat(22);
  await t.db.timelineShare.create({
    data: {
      weddingId: s.weddingId,
      label: 'Legacy',
      tokenHash: hashToken(token),
      keyVersion: 999,
    },
  });
  const [share] = await list(s);
  expect(share).toMatchObject({ status: 'active', url: null });
  const read = () => t.client().get(`/public/timeline-shares/${token}`);
  expect(await ok(read())).toMatchObject({ events: [{ date: '2001-01-01' }] });
  await revoke(s, share!);
  expect(errorCode(await read())).toBe('link_revoked');
});

it.each(['guest', 'household', 'merged'])(
  'hides an old copy after a %s deletion or merge',
  async (kind) => {
    const s = await createScene(t, { households: [1, 1] });
    const { weddingId, client, eventId } = s;
    const household = s.households[0]!;
    const guestId = household.guests[0]!;
    const { id } = await t.db.dayContact.create({
      data: { weddingId, guestId, name: 'Erased copy', role: 'other' },
    });
    await t.db.timelineItem.create({
      data: { weddingId, eventId, startTime: '11:00', title: 'Welcome', responsibleContactId: id },
    });
    const body = { ...simple, blocks: ['contacts'] };
    const link = await create(s, { ...body, contactIds: [id] });
    if (kind === 'guest')
      await t.db.guest.update({ where: { id: guestId }, data: { deletedAt: new Date() } });
    else
      await t.db.household.update({
        where: { id: household.id },
        data: kind === 'merged' ? { mergedIntoId: s.households[1]!.id } : { deletedAt: new Date() },
      });
    await gone(link);
    expect(await list(s)).toMatchObject([{ contactCount: 0, status: 'unavailable', url: null }]);
    expect(await ok(client.get(contacts(s)))).toMatchObject({ contacts: [] });
    expect(await ok(client.get(base(weddingId)))).toMatchObject({
      events: [{ items: [{ responsibleContact: null }] }],
    });
    expect(
      errorCode(await client.post(path(weddingId) + '/preview', { ...body, contactIds: [id] })),
    ).toBe('not_found');
    expect(
      errorCode(await client.post(path(weddingId), { ...input, ...body, contactIds: [id] })),
    ).toBe('stale_version');
    const { tables } = await weddingData(t.db, weddingId, { payments: false });
    expect(tables).toMatchObject({
      dayContacts: [],
      timelineShareContacts: [],
      timeline: [{ responsibleContactId: null }],
    });
    expect(
      await ok(client.get(`/weddings/${weddingId}/privacy/guests/${guestId}/export`)),
    ).toMatchObject({ dayContacts: [] });
  },
);

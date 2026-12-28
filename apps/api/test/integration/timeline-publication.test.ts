import type { DayContactListDto } from '@wp/core/contracts/day-contacts';
import type { SharePreviewDto, TimelineShareDto } from '@wp/core/contracts/timeline';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ok, tokenOf } from './fixtures.js';
import { addEvent, createScene, type Scene } from './floor-fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';
import { person } from './studio-fixtures.js';
import { reviewed } from './timeline-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const paths = (s: Scene) => {
  const base = `/weddings/${s.weddingId}/timeline`;
  return { contacts: base + '/contacts', shares: base + '/shares', items: base + '/items' };
};
const manual = () => ({
  source: 'manual',
  name: 'Host',
  role: 'host',
  phone: '+380670013945',
  requestId: crypto.randomUUID(),
});
const draft = (id: string) => ({
  blocks: ['timeline', 'contacts', 'addresses'],
  label: 'Team',
  role: 'host',
  contactIds: [id],
});
const open = (link: TimelineShareDto) =>
  t.client().get('/public/timeline-shares/' + tokenOf(link.url!));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-06-01T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

it('rejects every changed projection without writing a link or activity', async () => {
  const s = await createScene(t);
  const { client, weddingId, eventId } = s;
  const { shares, contacts, items } = paths(s);
  const { id } = await ok(client.post<{ id: string }>(contacts, manual()), 201);
  const item = await ok(
    client.post<{ id: string }>(items, { eventId, title: 'Dinner', startTime: '18:00' }),
    201,
  );
  const mutations = {
    address: () => ok(client.patch(s.base, { address: 'New place' })),
    title: () => ok(client.patch(s.base, { title: { uk: 'Вечеря' } })),
    date: () => ok(client.patch(s.base, { date: '2030-06-14' })),
    schedule: () => ok(client.patch(items + '/' + item.id, { startTime: '18:30' }), 204),
    pickedContact: () =>
      ok(client.patch(contacts + '/' + id, { version: 0, phone: '+380670013946' }), 204),
    deletedContact: () => ok(client.request('DELETE', contacts + '/' + id + '?version=1'), 204),
  };
  for (const [field, change] of Object.entries(mutations)) {
    const body = await reviewed(client, shares, draft(id));
    await change();
    const response = await client.post(shares, body);
    expect([response.status, errorCode(response)], field).toEqual([409, 'stale_version']);
  }
  expect(await t.db.timelineShare.count({ where: { weddingId } })).toBe(0);
  expect(await t.db.activityLog.count({ where: { weddingId, entityType: 'timeline_share' } })).toBe(
    0,
  );
  // The same plan reviewed again is accepted: the refusals came from the changes.
  const fresh = await ok(client.post<{ id: string }>(contacts, manual()), 201);
  const accepted = await client.post(shares, await reviewed(client, shares, draft(fresh.id)));
  expect(accepted.status).toBe(201);
  expect(await t.db.timelineShare.count({ where: { weddingId } })).toBe(1);
});

it.each(['add', 'remove'])(
  'rejects a stale preview after %s of an earlier event with unchanged expiry',
  async (action) => {
    const s = await createScene(t);
    const { client, weddingId } = s;
    const { shares, contacts } = paths(s);
    const { id } = await ok(client.post<{ id: string }>(contacts, manual()), 201);
    const addEarlier = () =>
      t.db.event.create({
        data: { weddingId, kind: 'ceremony', date: new Date('2030-06-14'), startTime: '12:00' },
      });
    const earlier = action === 'remove' ? await addEarlier() : null;
    const selection = draft(id);
    const preview = () => ok(client.post<SharePreviewDto>(shares + '/preview', selection));
    const before = await preview();
    if (earlier) await t.db.event.delete({ where: { id: earlier.id } });
    else await addEarlier();
    const publish = (view: SharePreviewDto) =>
      client.post<TimelineShareDto>(shares, {
        ...selection,
        fingerprint: view.fingerprint,
        requestId: crypto.randomUUID(),
      });
    const stale = await publish(before);
    expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
    expect(await t.db.timelineShare.count({ where: { weddingId } })).toBe(0);
    expect(await t.db.timelineShareContact.count({ where: { contactId: id } })).toBe(0);
    expect(
      await t.db.activityLog.count({ where: { weddingId, entityType: 'timeline_share' } }),
    ).toBe(0);
    const fresh = await preview();
    expect(fresh.expiresAt).toBe(before.expiresAt);
    expect(fresh.fingerprint).not.toBe(before.fingerprint);
    const link = await ok(publish(fresh), 201);
    expect(await ok(open(link))).toEqual(fresh.view);
  },
);

it('ignores hidden event dates and ordering but still binds scope and closing time', async () => {
  const s = await createScene(t);
  const { client, weddingId, eventId } = s;
  const { shares, contacts } = paths(s);
  const { id } = await ok(client.post<{ id: string }>(contacts, manual()), 201);
  const last = await addEvent(t, weddingId);
  const change = (date: string, sortOrder: number) =>
    t.db.event.update({ where: { id: eventId }, data: { date: new Date(date), sortOrder } });
  await change('2030-06-13', 0);
  const selection = { ...draft(id), blocks: ['contacts'] };
  const body = await reviewed(client, shares, selection);
  await change('2030-06-14', 1);
  expect((await reviewed(client, shares, selection)).fingerprint).toBe(body.fingerprint);
  const scoped = await client.post(shares, { ...body, eventId: last });
  expect([scoped.status, errorCode(scoped)]).toEqual([409, 'stale_version']);
  await ok(client.post(shares, body), 201);
  const next = await reviewed(client, shares, selection);
  await change('2030-06-16', 1);
  const stale = await client.post(shares, next);
  expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
});

it('ignores a private-only edit but binds the identities behind identical public details', async () => {
  const s = await createScene(t);
  const { client } = s;
  const { shares, contacts } = paths(s);
  const first = await ok(client.post<{ id: string }>(contacts, manual()), 201);
  const second = await ok(client.post<{ id: string }>(contacts, manual()), 201);
  const body = await reviewed(client, shares, draft(first.id));
  const swapped = await client.post(shares, { ...body, contactIds: [second.id] });
  expect([swapped.status, errorCode(swapped)]).toEqual([409, 'stale_version']);
  await ok(
    client.patch(contacts + '/' + first.id, { version: 0, privateNote: 'Cabinet only' }),
    204,
  );
  await ok(client.post(shares, body), 201);
});

it('requires confirmation for edit, refresh and removal while an unrevoked link is expired', async () => {
  const s = await createScene(t);
  const { client, weddingId, eventId } = s;
  const { contacts, shares } = paths(s);
  const vendor = await t.db.vendor.create({
    data: { weddingId, name: 'Host', phone: '+380670013945' },
  });
  const { id } = await ok(
    client.post<{ id: string }>(contacts, {
      requestId: crypto.randomUUID(),
      source: 'vendor',
      name: vendor.name,
      sourceCompany: null,
      vendorId: vendor.id,
      phoneE164: vendor.phone,
      role: 'host',
    }),
    201,
  );
  const link = await ok(
    client.post<TimelineShareDto>(shares, await reviewed(client, shares, draft(id))),
    201,
  );
  await t.db.vendor.update({ where: { id: vendor.id }, data: { phone: '+380670013946' } });
  const past = new Date('2020-06-15');
  await t.db.event.update({ where: { id: eventId }, data: { date: past } });
  const [before] = (await ok(client.get<DayContactListDto>(contacts))).contacts;
  expect(before!.inActiveShare).toBe(true);
  expect((await open(link)).status).toBe(410);
  const { phoneE164, vendorUpdatedAt } = before!.vendorPhoneChange!;
  const url = contacts + '/' + id;
  const edit = { version: before!.version, phone: '+380670013947' };
  const refresh = { version: before!.version, phoneE164, vendorUpdatedAt };
  for (const result of [
    await client.patch(url, edit),
    await client.post(url + '/refresh-vendor-phone', refresh),
    await client.request('DELETE', url + '?version=' + before!.version),
  ]) {
    expect([result.status, errorCode(result)]).toEqual([409, 'active_share_confirmation_required']);
  }
  expect(await t.db.dayContact.findUniqueOrThrow({ where: { id } })).toMatchObject({
    version: before!.version,
    phoneE164: vendor.phone,
    sourcePhone: vendor.phone,
  });
  expect(await t.db.activityLog.count({ where: { entityId: id } })).toBe(1);
  expect(await t.db.deletionRequest.count({ where: { dayContactId: id } })).toBe(0);
  await ok(client.patch(url, { ...edit, confirmActiveShare: true }), 204);
  expect((await open(link)).status).toBe(410);
  await ok(
    client.post(url + '/refresh-vendor-phone', {
      ...refresh,
      version: edit.version + 1,
      confirmActiveShare: true,
    }),
    204,
  );
  await ok(client.patch(s.base, { date: '2031-06-15' }));
  expect(await ok(open(link))).toMatchObject({ contacts: [{ phoneE164 }] });
});

it('lets only the owner revoke the link on an archived January 1 wedding with a February 20 event', async () => {
  vi.setSystemTime(new Date('2030-02-15T12:00:00Z'));
  try {
    const s = await createScene(t);
    const { weddingId, client } = s;
    const { shares, contacts, items } = paths(s);
    await ok(client.patch(s.base, { date: '2030-02-20' }));
    const { id } = await ok(client.post<{ id: string }>(contacts, manual()), 201);
    const body = await reviewed(client, shares, draft(id));
    const link = await ok(client.post<TimelineShareDto>(shares, body), 201);
    const helper = await person(t, 'archived-timeline');
    await t.db.weddingMember.create({
      data: { userId: helper.userId, weddingId, role: 'helper', sections: ['timeline'] },
    });
    await t.db.wedding.update({ where: { id: weddingId }, data: { date: new Date('2030-01-01') } });
    await t.db.payment.updateMany({ where: { weddingId }, data: { status: 'refunded' } });
    expect(await ok(open(link))).toMatchObject({ contacts: [{ name: 'Host' }] });
    const remove = contacts + '/' + id + '?version=0';
    const revoke = shares + '/' + link.id;
    for (const result of [
      await helper.client.request('DELETE', remove + '&confirmActiveShare=true'),
      await helper.client.request('DELETE', revoke),
      await client.request('DELETE', remove),
      await client.request('DELETE', remove + '&confirmActiveShare=true'),
      await client.post(contacts, manual()),
      await client.patch(contacts + '/' + id, {
        version: 0,
        name: 'Edit',
        confirmActiveShare: true,
      }),
      await client.post(items, { eventId: s.eventId, title: 'More', startTime: '12:00' }),
      await client.post(shares, body),
    ])
      expect([result.status, errorCode(result)]).toEqual([403, 'read_only']);
    expect(await ok(open(link))).toMatchObject({ contacts: [{ name: 'Host' }] });
    expect(await t.db.deletionRequest.count({ where: { dayContactId: id } })).toBe(0);
    await ok(client.request('DELETE', revoke), 204);
    expect((await open(link)).status).toBe(410);
  } finally {
    vi.useRealTimers();
  }
});

it('replays lost creation answers and simultaneous requests once per wedding after checking rights', async () => {
  const s = await createScene(t);
  const { client, weddingId } = s;
  const { shares, contacts } = paths(s);
  const helper = await person(t, 'no-timeline');
  await t.db.weddingMember.create({
    data: { userId: helper.userId, weddingId, role: 'helper', sections: ['guests'] },
  });
  const contactBody = manual();
  const postContact = () => ok(client.post<{ id: string }>(contacts, contactBody), 201);
  const [contact, duplicate] = await Promise.all([postContact(), postContact()]);
  expect(duplicate).toEqual(contact);
  expect(
    await ok(
      client.post(contacts, { ...contactBody, requestId: contactBody.requestId.toUpperCase() }),
      201,
    ),
  ).toEqual(contact);
  const shareBody = await reviewed(client, shares, draft(contact.id));
  const postShare = () => ok(client.post<TimelineShareDto>(shares, shareBody), 201);
  const [link, retry] = await Promise.all([postShare(), postShare()]);
  expect(retry).toEqual(link);
  await ok(
    client.patch(contacts + '/' + contact.id, {
      version: 0,
      phone: '+380670013946',
      confirmActiveShare: true,
    }),
    204,
  );
  const changed = await ok(client.post<SharePreviewDto>(shares + '/preview', draft(contact.id)));
  expect(changed.fingerprint).not.toBe(shareBody.fingerprint);
  expect(await postContact()).toEqual(contact);
  expect(await postShare()).toEqual(link);
  expect((await helper.client.post(contacts, contactBody)).status).toBe(403);
  expect((await helper.client.post(shares, shareBody)).status).toBe(403);
  expect(await t.db.dayContact.count({ where: { weddingId } })).toBe(1);
  expect(await t.db.timelineShare.count({ where: { weddingId } })).toBe(1);
  for (const action of ['day_contact.created', 'timeline_share.created']) {
    expect(await t.db.activityLog.count({ where: { weddingId, action } })).toBe(1);
  }
  const other = await createScene(t);
  const refused = await other.client.post(paths(other).contacts, contactBody);
  expect([refused.status, errorCode(refused)]).toEqual([409, 'stale_version']);
  expect(JSON.stringify(refused.body)).not.toContain(weddingId);
  const otherContact = await ok(
    other.client.post<{ id: string }>(paths(other).contacts, manual()),
    201,
  );
  expect(otherContact.id).not.toBe(contact.id);
  const otherBody = await reviewed(other.client, paths(other).shares, draft(otherContact.id));
  await ok(
    other.client.post(paths(other).shares, { ...otherBody, requestId: shareBody.requestId }),
    201,
  );
});

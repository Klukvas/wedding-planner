import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { lockWedding, type Tx } from '../../src/infra/transaction.js';
import { addHousehold, couple, linkOf, ok, openLink } from './fixtures.js';
import { errorCode, startTestApp, type Reply, type TestApp } from './harness.js';
import { createScene } from './floor-fixtures.js';
import { reviewed } from './timeline-fixtures.js';
import { person } from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
// Role links close after the wedding (2030); a fixed clock keeps them open on any real date.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2029-06-15T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => t.close());

async function duringWeddingLock(
  weddingId: string,
  request: () => Promise<Reply>,
  revoke: (tx: Tx) => Promise<unknown>,
) {
  let pending: Promise<Reply> | undefined;
  await t.db.$transaction(async (tx) => {
    await lockWedding(tx, weddingId);
    const [owner] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    pending = request();
    const deadline = performance.now() + 3000;
    while (performance.now() < deadline) {
      const waiting = await t.db.$queryRaw<unknown[]>`
        SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND ${owner!.pid} = ANY(pg_blocking_pids(pid))`;
      if (waiting.length) {
        await revoke(tx);
        return;
      }
      await sleep(10);
    }
    throw new Error('Request did not wait for the wedding lock');
  });
  return pending!;
}

it.each(['guest', 'household', 'bulk', 'erase'] as const)(
  'refuses %s removal after membership is lost, before disclosing impact or deleting',
  async (kind) => {
    const f = await couple(t, kind + '@example.test');
    const { client, base, userId, weddingId } = f;
    const h = await addHousehold(f, {
      guests: [{ firstName: 'First' }],
    });
    const guestId = h.guests[0]!.id;
    const contact = await t.db.dayContact.create({
      data: { weddingId, guestId, name: 'First', role: 'parent' },
    });
    const requests = {
      guest: () => client.request('DELETE', base + '/guests/' + guestId),
      household: () => client.request('DELETE', base + '/households/' + h.id),
      bulk: () =>
        client.post(base + '/guests/bulk', {
          action: 'delete',
          guestIds: [guestId],
          confirm: true,
          confirmedDayContacts: 1,
          confirmedGuestIds: [guestId],
        }),
      erase: () =>
        client.post(base + '/privacy/guests/' + guestId + '/erase', {
          confirm: true,
          confirmedDayContacts: 1,
        }),
    };
    const result = await duringWeddingLock(weddingId, requests[kind], (tx) =>
      tx.weddingMember.deleteMany({ where: { userId, weddingId } }),
    );
    expect([result.status, errorCode(result)]).toEqual([404, 'not_found']);
    expect(JSON.stringify(result.body)).not.toContain('dayContacts');
    expect(await t.db.guest.findUnique({ where: { id: guestId } })).toMatchObject({
      deletedAt: null,
    });
    expect(await t.db.dayContact.count({ where: { id: contact.id } })).toBe(1);
    expect(await t.db.deletionRequest.count({ where: { guestId } })).toBe(0);
  },
);

it('refuses to move an event if membership is lost while waiting for the wedding lock', async () => {
  const { weddingId, eventId, userId, client, base } = await createScene(t);
  const date = new Date('2020-06-15');
  await t.db.event.update({ where: { id: eventId }, data: { date } });
  const result = await duringWeddingLock(
    weddingId,
    () => client.patch(base, { date: '2031-06-15' }),
    (tx) => tx.weddingMember.deleteMany({ where: { weddingId, userId } }),
  );
  expect([result.status, errorCode(result)]).toEqual([404, 'not_found']);
  expect(await t.db.event.findUniqueOrThrow({ where: { id: eventId } })).toMatchObject({ date });
});

it('refuses a map-only event change if membership is lost while waiting for the lock', async () => {
  const { weddingId, eventId, userId, client, base } = await createScene(t);
  const before = await t.db.event.findUniqueOrThrow({ where: { id: eventId } });
  const result = await duringWeddingLock(
    weddingId,
    () => client.patch(base, { mapUrl: 'https://maps.example.test/moved' }),
    (tx) => tx.weddingMember.deleteMany({ where: { weddingId, userId } }),
  );
  expect([result.status, errorCode(result)]).toEqual([404, 'not_found']);
  expect(await t.db.event.findUniqueOrThrow({ where: { id: eventId } })).toEqual(before);
});

it.each(['events', 'settings', 'date'])(
  'refuses a waiting date write via %s after membership loss',
  async (route) => {
    const { weddingId, userId, client, base } = await couple(t, route + '@example.test');
    const path = base + '/' + route;
    const date = '2031-06-15';
    const events = () =>
      t.db.event.findMany({
        where: { weddingId },
        select: { id: true, date: true },
        orderBy: { id: 'asc' },
      });
    const before = await events();
    const result = await duringWeddingLock(
      weddingId,
      () =>
        route === 'events'
          ? client.post(path, { kind: 'other', startTime: '12:00', date })
          : client.patch(path, { date }),
      (tx) => tx.weddingMember.deleteMany({ where: { weddingId, userId } }),
    );
    expect([result.status, errorCode(result)]).toEqual([404, 'not_found']);
    expect(await events()).toEqual(before);
    expect(await t.db.wedding.findUniqueOrThrow({ where: { id: weddingId } })).toMatchObject({
      date: before[0]!.date,
    });
  },
);

it.each(['revoke', 'reissue'])(
  'keeps the companion and copy after invite %s while waiting',
  async (action) => {
    const f = await couple(t, action + '@example.test');
    const h = await addHousehold(f, {
      guests: [{ firstName: 'First' }, { firstName: 'Companion' }],
    });
    const guestId = h.guests[1]!.id;
    await t.db.guest.update({ where: { id: guestId }, data: { isPlusOne: true } });
    const contact = await t.db.dayContact.create({
      data: { weddingId: f.weddingId, guestId, name: 'Companion', role: 'host' },
    });
    const guest = await openLink(t, await linkOf(f, h.id));
    const { householdPublicId, householdVersion } = await guest.view();
    const path = f.base + '/households/' + h.id + '/invite-link';
    const result = await duringWeddingLock(
      f.weddingId,
      () =>
        guest.client.post(`/guest/${guest.publicId}/plus-ones/remove`, {
          householdPublicId,
          householdVersion,
          guestId,
        }),
      () =>
        ok(
          action === 'reissue'
            ? f.client.post(path + '/reissue')
            : f.client.request('DELETE', path),
        ),
    );
    expect(errorCode(result)).toBe('link_revoked');
    expect(await t.db.guest.findUnique({ where: { id: guestId } })).toMatchObject({
      deletedAt: null,
    });
    expect(await t.db.dayContact.count({ where: { id: contact.id } })).toBe(1);
    expect(await t.db.deletionRequest.count({ where: { guestId } })).toBe(0);
  },
);

it('denies a waiting copy when the helper loses guest access but keeps timeline access', async () => {
  const f = await couple(t, 'copy@example.test');
  const h = await addHousehold(f, { guests: [{ firstName: 'First' }] });
  const { client, userId } = await person(t, 'helper');
  const { weddingId } = f;
  const { id } = await t.db.weddingMember.create({
    data: { weddingId, userId, role: 'helper', sections: ['guests', 'timeline'] },
  });
  const result = await duringWeddingLock(
    weddingId,
    () =>
      client.post(f.base + '/timeline/contacts', {
        requestId: crypto.randomUUID(),
        role: 'host',
        source: 'guest',
        guestId: h.guests[0]!.id,
        name: 'First',
        phoneE164: null,
      }),
    (tx) => tx.weddingMember.update({ where: { id }, data: { sections: ['timeline'] } }),
  );
  expect([result.status, errorCode(result)]).toEqual([403, 'forbidden']);
  expect(await t.db.dayContact.count({ where: { weddingId } })).toBe(0);
});

it.each(['membership', 'plan'])('refuses a waiting role link after losing %s', async (loss) => {
  const { weddingId, userId, client } = await createScene(t);
  const path = `/weddings/${weddingId}/timeline/shares`;
  const contact = await t.db.dayContact.create({ data: { weddingId, role: 'host', name: 'Host' } });
  const body = await reviewed(client, path, {
    label: 'Host',
    role: 'host',
    blocks: ['contacts'],
    contactIds: [contact.id],
  });
  const result = await duringWeddingLock(
    weddingId,
    () => client.post(path, body),
    async (tx) => {
      if (loss === 'membership')
        await tx.weddingMember.deleteMany({ where: { userId, weddingId } });
      else await tx.payment.updateMany({ where: { weddingId }, data: { status: 'refunded' } });
    },
  );
  expect([result.status, errorCode(result)]).toEqual(
    loss === 'membership' ? [404, 'not_found'] : [403, 'feature_unavailable'],
  );
  expect(await t.db.timelineShare.count({ where: { weddingId } })).toBe(0);
  expect(await t.db.timelineShareContact.count({ where: { contactId: contact.id } })).toBe(0);
  expect(await t.db.activityLog.count({ where: { weddingId, entityType: 'timeline_share' } })).toBe(
    0,
  );
});

import type {
  DayContactListDto,
  GuestContactSourceDto,
  VendorContactSourceDto,
} from '@wp/core/contracts/day-contacts';
import type { GuestRemovalImpact } from '@wp/core/contracts/guests';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { addHousehold, couple, ok, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
let contacts: string;
beforeAll(async () => {
  t = await startTestApp();
});
beforeEach(async () => {
  f = await couple(t, crypto.randomUUID() + '@example.test');
  contacts = f.base + '/timeline/contacts';
});
afterAll(() => t.close());

const family = () =>
  addHousehold(f, {
    guests: [{ firstName: 'First' }, { firstName: 'Second' }],
  });

it.each(['+431234', '+491234'])(
  'offers a guest with %s without a non-callable number',
  async (phone) => {
    const h = await addHousehold(f, { phone, guests: [{ firstName: 'First' }] });
    expect(h.phoneE164).toBe(phone);
    const guestId = h.guests[0]!.id;
    const guests = await ok(f.client.get<GuestContactSourceDto[]>(contacts + '/sources/guests'));
    const guest = guests.find((g) => g.id === guestId)!;
    expect(guest.phoneE164).toBeNull();
    const { id } = await ok(
      f.client.post<{ id: string }>(contacts, {
        requestId: crypto.randomUUID(),
        role: 'host',
        source: 'guest',
        guestId,
        name: guest.name,
        phoneE164: guest.phoneE164,
      }),
      201,
    );
    expect(await t.db.dayContact.findUnique({ where: { id } })).toMatchObject({
      guestId,
      phoneE164: null,
    });
  },
);

it('refuses changed guest names and vendor names or companies even when the number stayed the same', async () => {
  const h = await family();
  const guestId = h.guests[0]!.id;
  const { id: vendorId } = await t.db.vendor.create({
    data: { weddingId: f.weddingId, name: 'Studio', contactName: 'Host' },
  });
  const guests = await ok(f.client.get<GuestContactSourceDto[]>(contacts + '/sources/guests'));
  const [vendor] = await ok(f.client.get<VendorContactSourceDto[]>(contacts + '/sources/vendors'));
  const guest = guests.find((g) => g.id === guestId)!;
  const stale = async (input: object) => {
    const reply = await f.client.post(contacts, {
      ...input,
      requestId: crypto.randomUUID(),
      role: 'host',
    });
    expect([reply.status, errorCode(reply)]).toEqual([409, 'stale_version']);
    expect(JSON.stringify(reply.body)).not.toContain('Changed');
  };
  await t.db.guest.update({ where: { id: guestId }, data: { lastName: 'Changed' } });
  await stale({ source: 'guest', guestId, name: guest.name, phoneE164: guest.phoneE164 });
  const input = {
    source: 'vendor',
    vendorId,
    name: vendor!.name,
    sourceCompany: vendor!.company,
    company: 'Custom company',
    phoneE164: vendor!.phoneE164,
  };
  await t.db.vendor.update({ where: { id: vendorId }, data: { contactName: 'Changed' } });
  await stale(input);
  await t.db.vendor.update({
    where: { id: vendorId },
    data: { contactName: 'Host', name: 'Changed' },
  });
  await stale(input);
  expect(await t.db.dayContact.count({ where: { weddingId: f.weddingId } })).toBe(0);
});

it('keeps the original canonical baseline when a local number later resolves in another timezone', async () => {
  const { weddingId } = f;
  const { id: vendorId } = await t.db.vendor.create({
    data: { weddingId, name: 'Studio', phone: '50.123.45.67' },
  });
  const { id } = await ok(
    f.client.post<{ id: string }>(contacts, {
      source: 'vendor',
      vendorId,
      role: 'host',
      name: 'Studio',
      sourceCompany: null,
      phoneE164: '+380501234567',
      requestId: crypto.randomUUID(),
    }),
    201,
  );
  await t.db.wedding.update({ where: { id: weddingId }, data: { timezone: 'Europe/Warsaw' } });
  const read = async () => (await ok(f.client.get<DayContactListDto>(contacts))).contacts[0]!;
  expect(await read()).toMatchObject({
    phoneE164: '+380501234567',
    vendorPhoneChange: { phoneE164: '+48501234567' },
  });
  await t.db.vendor.update({ where: { id: vendorId }, data: { phone: '+380501234567' } });
  await ok(f.client.patch(contacts + '/' + id, { version: 0, phone: null }), 204);
  expect((await read()).vendorPhoneChange).toBeUndefined();
});

it('does not transfer an explicit bulk confirmation between guests with identical losses', async () => {
  const h = await family();
  const [a, b] = h.guests.map((g) => g.id);
  await t.db.dayContact.createMany({
    data: h.guests.map((g) => ({
      weddingId: f.weddingId,
      guestId: g.id,
      name: g.firstName,
      role: 'parent' as const,
    })),
  });
  const remove = (guestId: string, confirmation?: GuestRemovalImpact) =>
    f.client.post<{ error: { details: GuestRemovalImpact } }>(f.base + '/guests/bulk', {
      action: 'delete',
      guestIds: [guestId],
      confirm: !!confirmation,
      confirmedGuestIds: confirmation?.guestIds,
      confirmedDayContacts: confirmation?.dayContacts,
    });
  const initial = await remove(a!);
  expect(errorCode(initial)).toBe('confirmation_required');
  const impact = initial.body.error.details;
  expect(impact).toMatchObject({ dayContacts: 1, guestIds: [a] });
  for (const approval of [impact, { ...impact, guestIds: undefined }]) {
    const changed = await remove(b!, approval);
    expect(errorCode(changed)).toBe('confirmation_required');
    expect(changed.body.error.details).toMatchObject({ dayContacts: 1, guestIds: [b] });
  }
  expect(await t.db.dayContact.count({ where: { weddingId: f.weddingId } })).toBe(2);
  expect(await t.db.guest.count({ where: { weddingId: f.weddingId, deletedAt: null } })).toBe(2);
});

it.each(['guest', 'household', 'bulk'])(
  'erases only returning guests’ old copies on %s restore',
  async (kind) => {
    const { weddingId, userId, client, base } = f;
    const h = await family();
    const guestId = h.guests[0]!.id;
    const deletedAt = new Date();
    const contacts = await Promise.all(
      h.guests.map((g) =>
        t.db.dayContact.create({
          data: { weddingId, guestId: g.id, name: g.firstName, role: 'parent' },
        }),
      ),
    );
    await t.db.guest.update({ where: { id: guestId }, data: { deletedAt } });
    if (kind === 'household') {
      await t.db.guest.update({
        where: { id: h.guests[1]!.id },
        data: { deletedAt: new Date(+deletedAt - 1000) },
      });
      await t.db.household.update({ where: { id: h.id }, data: { deletedAt } });
      await ok(client.post(base + '/households/' + h.id + '/restore'));
    } else if (kind === 'bulk') {
      await ok(client.post(base + '/guests/bulk', { action: 'restore', guestIds: [guestId] }));
    } else {
      await ok(client.post(base + '/guests/' + guestId + '/restore'));
    }
    expect(await t.db.guest.findUnique({ where: { id: guestId } })).toMatchObject({
      deletedAt: null,
    });
    expect(await t.db.dayContact.findMany({ where: { weddingId } })).toEqual([contacts[1]]);
    expect(
      await t.db.deletionRequest.findMany({ where: { weddingId, kind: 'day_contact' } }),
    ).toMatchObject([
      {
        dayContactId: contacts[0]!.id,
        guestId,
        requestedByUserId: userId,
        executedAt: expect.any(Date),
      },
    ]);
  },
);

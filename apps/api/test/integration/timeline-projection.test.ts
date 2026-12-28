import type { SharePreviewDto, TimelineShareDto } from '@wp/core/contracts/timeline';
import { TIMELINE_SHARE_BLOCKS, TIMELINE_SHARE_ROLES } from '@wp/core/timeline';
import { hashToken } from '@wp/core/tokens';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ok, tokenOf } from './fixtures.js';
import { createScene, type Scene } from './floor-fixtures.js';
import { startTestApp, type TestApp } from './harness.js';
import { reviewed } from './timeline-fixtures.js';

const forbidden = {
  budget: 176385424,
  contract: 'private-contract-482.pdf',
  guest: 'Unpicked-guest-481',
  householdPhone: '+380670013945',
  allergy: 'private-allergy-321',
  seating: 'private-rule-421',
  contact: 'Unpicked-contact-722',
  phone: '+380670013946',
  note: 'private-note-423',
  email: 'hidden-8@example.test',
  sourcePhone: '+380670013947',
  responsible: 'private-responsible-422',
  label: 'private-label-622',
  event: 'private-event-description-218',
  otherAddress: 'Out-of-scope-avenue-617',
  disabledTitle: 'Przyjęcie',
};
const event = { kind: 'banquet', title: { uk: 'Вечеря' }, date: '2030-06-15' };
const address = {
  venueName: 'Garden',
  address: 'Plaza',
  mapUrl: 'https://example.test/map',
  latitude: 50,
  longitude: 31,
};
const selected = {
  name: 'Selected host',
  role: 'host' as const,
  company: 'Team',
  phoneE164: '+380670013948',
  callFor: 'Music',
  arrivalTime: '14:30',
};
let t: TestApp;
let scene: Scene;
let picked: string;
let path: string;
let logs = '';
beforeAll(async () => {
  t = await startTestApp({
    env: { LOG_LEVEL: 'info' },
    log: (line) => {
      logs += line;
    },
  });
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-06-01T12:00:00Z') });
  logs = '';
  scene = await createScene(t, { households: [1] });
  const { weddingId, eventId, households } = scene;
  path = `/weddings/${weddingId}/timeline/shares`;
  const guestId = households[0]!.guests[0]!;
  await t.db.household.update({
    where: { id: households[0]!.id },
    data: { phoneE164: forbidden.householdPhone },
  });
  await t.db.guest.update({ where: { id: guestId }, data: { firstName: forbidden.guest } });
  await t.db.dietaryNote.create({
    data: {
      weddingId,
      guestId,
      text: forbidden.allergy,
      consentAt: new Date(),
      consentVersion: '1',
      consentSource: 'guest',
    },
  });
  await t.db.seatingRule.create({
    data: {
      weddingId,
      eventId,
      id: forbidden.seating + weddingId,
      type: 'apart',
      members: { create: { guestId } },
    },
  });
  const file = await t.db.storedFile.create({
    data: {
      weddingId,
      purpose: 'vendor_contract',
      storageKey: 'contract-' + weddingId,
      originalName: forbidden.contract,
      mimeType: 'application/pdf',
      sizeBytes: 98,
    },
  });
  const vendor = await t.db.vendor.create({
    data: { weddingId, name: 'Vendor', contractFileId: file.id, totalMinor: forbidden.budget },
  });
  const category = await t.db.budgetCategory.create({ data: { weddingId, name: 'Food' } });
  await t.db.budgetItem.create({
    data: { weddingId, categoryId: category.id, title: 'Food', plannedMinor: forbidden.budget },
  });
  await t.db.event.update({
    where: { id: eventId },
    data: {
      title: { uk: event.title.uk, pl: forbidden.disabledTitle },
      description: { uk: forbidden.event },
      ...address,
    },
  });
  picked = (
    await t.db.dayContact.create({
      data: {
        weddingId,
        eventId,
        ...selected,
        email: forbidden.email,
        sourcePhone: forbidden.sourcePhone,
        vendorId: vendor.id,
        privateNote: forbidden.note,
      },
    })
  ).id;
  const other = await t.db.dayContact.create({
    data: { weddingId, name: forbidden.contact, phoneE164: forbidden.phone, role: 'other' },
  });
  for (const [i, id] of [picked, other.id].entries()) {
    await t.db.timelineItem.create({
      data: {
        weddingId,
        eventId,
        startTime: `1${i}:00`,
        durationMin: 20,
        title: 'Music',
        description: 'As written',
        location: 'Room',
        responsible: forbidden.responsible,
        responsibleContactId: id,
      },
    });
  }
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => t.close());

for (const role of TIMELINE_SHARE_ROLES) {
  it(`projects all seven block combinations for ${role} and no other fields`, async () => {
    const { client, weddingId, eventId } = scene;
    await t.db.event.create({
      data: {
        weddingId,
        kind: 'ceremony',
        startTime: '09:00',
        date: new Date(event.date),
        address: forbidden.otherAddress,
      },
    });
    for (let mask = 1; mask < 8; mask++) {
      logs = '';
      const blocks = TIMELINE_SHARE_BLOCKS.filter((_, i) => mask & (1 << i));
      const draft = { label: forbidden.label, role, blocks, eventId };
      const contactIds = mask & 4 ? [picked] : [];
      const before = await t.db.timelineShare.count({ where: { weddingId } });
      const preview = await ok(
        client.post<SharePreviewDto>(`${path}/preview`, { ...draft, contactIds }),
      );
      expect(await t.db.timelineShare.count({ where: { weddingId } })).toBe(before);
      expect(Object.keys(preview).sort()).toEqual(['expiresAt', 'fingerprint', 'timezone', 'view']);
      const share = await ok(
        client.post<TimelineShareDto>(path, {
          ...draft,
          contactIds,
          fingerprint: preview.fingerprint,
          requestId: crypto.randomUUID(),
        }),
        201,
      );
      expect(share).toMatchObject({
        ...draft,
        status: 'active',
        contactCount: contactIds.length,
        expiresAt: '2030-06-17T21:00:00.000Z',
      });
      expect(preview.expiresAt).toBe(share.expiresAt);
      const token = tokenOf(share.url!);
      const stored = await t.db.timelineShare.findUniqueOrThrow({ where: { id: share.id } });
      expect(stored.tokenHash).toBe(hashToken('timeline-role:' + token));
      expect(stored.tokenHash).not.toBe(hashToken(token));
      const response = await fetch(`${t.url}/api/v1/public/timeline-shares/${token}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(response.headers.get('x-robots-tag')).toContain('noindex');
      const raw = await response.text();
      for (const value of [...Object.values(forbidden), picked, weddingId, eventId])
        expect(raw).not.toContain(String(value));
      const view: unknown = JSON.parse(raw);
      expect(view).toStrictEqual(preview.view);
      const items = [0, 1].map((i) => ({
        startTime: `1${i}:00`,
        dayOffset: 0,
        durationMin: 20,
        title: 'Music',
        description: 'As written',
        startsAt: `2030-06-15T0${7 + i}:00:00.000Z`,
        ...(mask & 2 ? { location: 'Room' } : {}),
        ...(mask & 4 && !i ? { responsible: selected.name } : {}),
      }));
      expect(view).toStrictEqual({
        brand: {
          source: 'neutral',
          name: t.config.brand.name,
          logoUrl: null,
          accentColor: null,
          website: null,
          poweredBy: true,
        },
        partner1Name: 'Олена',
        partner2Name: 'Тарас',
        locales: ['uk', 'en'],
        defaultLocale: 'uk',
        role,
        ...(mask & 1
          ? {
              events: [
                {
                  ...event,
                  zone: { timezone: 'Europe/Kyiv', offsetMinutes: 180, label: 'GMT+3' },
                  items,
                },
              ],
            }
          : {}),
        ...(mask & 2
          ? { addresses: [{ ...event, ...address, latitude: null, longitude: null }] }
          : {}),
        ...(mask & 4 ? { contacts: [{ ...selected, event }] } : {}),
      });
      await ok(client.request('DELETE', `${path}/${share.id}`), 204);
      const activity = await t.db.activityLog.findMany({
        where: { entityId: share.id },
        orderBy: { action: 'asc' },
      });
      expect(activity.map((row) => row.meta)).toEqual([
        { role, blocks, contactCount: contactIds.length },
        null,
      ]);
      expect(logs).toContain(path + '/preview');
      expect(logs).toContain('/public/timeline-shares/[redacted]');
      for (const value of [forbidden.label, selected.name, selected.phoneE164, token]) {
        expect(JSON.stringify(activity) + logs).not.toContain(value);
      }
    }
  });
}

it('keeps foreign selections out even when a corrupt join exists', async () => {
  const foreign = await createScene(t);
  const contact = await t.db.dayContact.create({
    data: { weddingId: foreign.weddingId, name: 'Foreign', role: 'other' },
  });
  const draft = { label: 'safe', role: 'venue', blocks: ['contacts'], eventId: scene.eventId };
  const { client } = scene;
  const share = await ok(
    client.post<TimelineShareDto>(
      path,
      await reviewed(client, path, { ...draft, contactIds: [picked] }),
    ),
    201,
  );
  await t.db.timelineShareContact.create({ data: { shareId: share.id, contactId: contact.id } });
  const open = () =>
    ok(t.client().get<{ contacts: unknown[] }>(`/public/timeline-shares/${tokenOf(share.url!)}`));
  expect((await open()).contacts).toEqual([{ ...selected, event }]);
  await t.db.dayContact.update({ where: { id: picked }, data: { eventId: foreign.eventId } });
  const seen = await open();
  expect(seen.contacts).toHaveLength(1);
  expect(seen.contacts[0]).not.toHaveProperty('event');
  expect(seen.contacts[0]).not.toHaveProperty('arrivalTime');
});

it('uses null in every block when all event translations are disabled', async () => {
  await t.db.event.update({
    where: { id: scene.eventId },
    data: { title: { pl: forbidden.disabledTitle } },
  });
  const preview = await ok(
    scene.client.post<SharePreviewDto>(path + '/preview', {
      label: 'Team',
      role: 'host',
      blocks: TIMELINE_SHARE_BLOCKS,
      contactIds: [picked],
    }),
  );
  expect(preview.view).toMatchObject({
    events: [{ title: null }],
    addresses: [{ title: null }],
    contacts: [{ event: { title: null } }],
  });
  expect(JSON.stringify(preview)).not.toContain(forbidden.disabledTitle);
});

it('exposes coordinates only as a complete fallback for a missing map URL', async () => {
  const { eventId, client } = scene;
  const preview = async () =>
    (
      await ok(
        client.post<SharePreviewDto>(path + '/preview', {
          role: 'venue',
          label: 'Venue',
          blocks: ['addresses'],
          eventId,
          contactIds: [],
        }),
      )
    ).view.addresses;
  await t.db.event.update({ where: { id: eventId }, data: { mapUrl: null } });
  expect(await preview()).toEqual([{ ...event, ...address, mapUrl: null }]);
  await t.db.event.update({ where: { id: eventId }, data: { latitude: null } });
  expect(await preview()).toMatchObject([{ mapUrl: null, latitude: null, longitude: null }]);
});

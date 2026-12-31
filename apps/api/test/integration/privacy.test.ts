/** Deletion, retention, exports and the replay after a restore, with real files. */
import { inflateRawSync } from 'node:zlib';
import type {
  AccountPrivacyDto,
  DeletionStateDto,
  WeddingPrivacyDto,
} from '@wp/core/contracts/privacy';
import type { SiteEditorDto } from '@wp/core/contracts/site';
import { addDays, addMonths, toDbDate, todayIn } from '@wp/core/time';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { DeletionService } from '../../src/modules/privacy/deletion.service.js';
import { DeletionJournal } from '../../src/modules/privacy/journal.js';
import { Replay } from '../../src/modules/privacy/replay.js';
import { Retention } from '../../src/modules/privacy/retention.js';
import { readFileMail } from '../../src/providers/mail/file.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import { addHousehold, couple, linkOf, ok, openLink, upload, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type Client, type Reply, type TestApp } from './harness.js';
import { join as joinTeam, person, studio, weddingTeam } from './studio-fixtures.js';

let t: TestApp;
let storage: StorageProvider;
beforeAll(async () => {
  t = await startTestApp();
  storage = t.app.get<StorageProvider>(STORAGE);
});
afterAll(() => t.close());

const DAY = 86_400_000;
const PASSWORD = 'correct-horse-battery';
const later = (days: number) => new Date(Date.now() + days * DAY);
let serial = 0;

const newCouple = () => {
  serial += 1;
  return couple(t, `privacy${serial}@example.test`);
};

const run = (now = new Date()) => t.app.get(DeletionService).executeDue(now);
const journal = () => t.app.get(DeletionJournal);
const emailOf = (userId: string) =>
  t.db.user.findUniqueOrThrow({ where: { id: userId } }).then((u) => u.email);
/** A guest list waiting to be imported holds names and contacts too. */
const previewIn = (who: { client: Client }, weddingId: string) =>
  ok(who.client.post(`/weddings/${weddingId}/guests/import/preview`, { text: 'Ліна Гай +1' }));
const previews = (where: { weddingId?: string; userId?: string }) =>
  t.db.importPreview.count({ where });
/** For a wedding that no longer takes new ones through the API. */
const storedPreview = (weddingId: string, userId: string) =>
  t.db.importPreview.create({
    data: {
      id: crypto.randomUUID(),
      weddingId,
      userId,
      data: Buffer.from('x'),
      size: 1,
      expiresAt: later(1),
    },
  });

/** A household with every kind of personal data and one stored file. */
async function populate(f: Fixture) {
  const household = await addHousehold(f, {
    name: 'Шевчук Марія',
    phone: '+380671234567',
    email: 'family@example.test',
    note: 'друзі з університету',
    guests: [{ firstName: 'Марія', lastName: 'Шевчук' }, { firstName: 'Петро' }],
    events: [f.events.ceremony, f.events.banquet],
  });
  const guest = await openLink(t, await linkOf(f, household.id));
  const view = await guest.view();
  await ok(
    guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
      householdPublicId: view.householdPublicId,
      householdVersion: view.householdVersion,
      locale: 'uk',
      idempotencyKey: `key-${household.id}`,
      message: 'Чекаємо на свято',
      guests: [
        {
          guestId: view.guests[0]!.id,
          responses: [{ eventId: f.events.banquet, status: 'attending' }],
          dietary: { text: 'арахіс', consent: true },
        },
      ],
    }),
  );
  const photo = await sharp({
    create: { width: 600, height: 400, channels: 3, background: '#556677' },
  })
    .jpeg()
    .toBuffer();
  await ok(upload<SiteEditorDto>(t, f.client, `${f.base}/site/media`, photo, { target: 'hero' }));
  const file = await t.db.storedFile.findFirstOrThrow({ where: { weddingId: f.weddingId } });
  const guestId = view.guests[0]!.id;
  return { household, guest, guestId, otherId: view.guests[1]!.id, key: file.storageKey };
}

async function download(client: Client, path: string) {
  const response = await fetch(`${t.url}/api/v1${path}`, {
    headers: { cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
  });
  return { status: response.status, headers: response.headers, body: await response.arrayBuffer() };
}

/** Reads the entries through the central directory, as unzip programs do. */
function unzip(bytes: Buffer): Map<string, Buffer> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const entries = new Map<string, Buffer>();
  let offset = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i += 1) {
    const size = bytes.readUInt32LE(offset + 20);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const local = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const start = local + 30 + nameLength;
    entries.set(name, inflateRawSync(bytes.subarray(start, start + size)));
    offset += 46 + nameLength;
  }
  return entries;
}

const deleteWedding = (f: Fixture, password = PASSWORD) =>
  f.client.post<DeletionStateDto>(`${f.base}/privacy/deletion`, { password });
const keepWedding = (f: Fixture) => f.client.request('DELETE', `${f.base}/privacy/deletion`);
const privacyOf = (f: Fixture) => ok(f.client.get<WeddingPrivacyDto>(`${f.base}/privacy`));

describe('exports', () => {
  it('scopes contact details to the guest and omits the vendor baseline from both archives', async () => {
    const f = await newCouple();
    const { guestId, otherId } = await populate(f);
    const { weddingId } = f;
    const vendor = await t.db.vendor.create({ data: { weddingId, name: 'Vendor' } });
    const first = await t.db.dayContact.create({
      data: {
        weddingId,
        guestId,
        name: '=Formula',
        role: 'parent',
        phoneE164: '+380670017653',
        email: 'copy@example.test',
        privateNote: 'Private contact note',
      },
    });
    await t.db.dayContact.createMany({
      data: [
        { weddingId, guestId: otherId, name: 'Other guest', role: 'witness' },
        {
          weddingId,
          vendorId: vendor.id,
          sourcePhone: '+380670017654',
          name: 'Vendor',
          role: 'music',
        },
      ],
    });
    await t.db.timelineItem.create({
      data: {
        weddingId,
        eventId: f.events.ceremony,
        title: 'Welcome',
        startTime: '15:00',
        responsibleContactId: first.id,
      },
    });
    const guest = `${f.base}/privacy/guests/${guestId}`;
    const report = await ok(f.client.get<{ dayContacts: unknown[] }>(`${guest}/export`));
    expect(report.dayContacts).toEqual([
      {
        name: first.name,
        role: first.role,
        phoneE164: first.phoneE164,
        email: first.email,
        arrivalTime: null,
        company: null,
        callFor: null,
      },
    ]);
    const helper = await person(t, 'diet-only');
    await t.db.weddingMember.create({
      data: { userId: helper.userId, weddingId, role: 'helper', sections: ['dietary'] },
    });
    const reportForHelper = () => ok(helper.client.get(`${guest}/export`));
    expect(await reportForHelper()).not.toHaveProperty('dayContacts');
    const grant = (sections: string[]) =>
      t.db.weddingMember.updateMany({
        where: { userId: helper.userId, weddingId },
        data: { sections },
      });
    await grant(['dietary', 'timeline']);
    expect(await reportForHelper()).not.toHaveProperty('dayContacts');
    await grant(['dietary', 'timeline', 'guests']);
    expect(await reportForHelper()).toMatchObject({ dayContacts: report.dayContacts });

    const archives = [
      [`${f.base}/privacy/export`, ''],
      ['/privacy/account/export', `weddings/${weddingId}/`],
    ] as const;
    for (const [path, prefix] of archives) {
      const files = unzip(Buffer.from((await download(f.client, path)).body));
      const data = files.get(`${prefix}data.json`)!.toString();
      const csv = files.get(`${prefix}csv/dayContacts.csv`)!.toString();
      expect(JSON.parse(data)).toMatchObject({
        dayContacts: expect.arrayContaining([
          expect.objectContaining({ id: first.id, guestId, privateNote: first.privateNote }),
        ]),
        timeline: [{ responsibleContactId: first.id }],
      });
      expect(csv).toContain("'=Formula");
      expect(csv).toContain("'+380670017653");
      expect(csv).toContain('Private contact note');
      expect(data + csv).not.toMatch(/sourcePhone|380670017654|tokenHash/);
    }
    await ok(f.client.post(`${guest}/erase`, { confirm: true, confirmedDayContacts: 1 }), 204);
    for (const [path, prefix] of archives) {
      const files = unzip(Buffer.from((await download(f.client, path)).body));
      const data = files.get(`${prefix}data.json`)!.toString();
      const csv = files.get(`${prefix}csv/dayContacts.csv`)!.toString();
      expect(data + csv).not.toMatch(/Formula|380670017653|Private contact note|copy@example.test/);
      expect(csv).toContain('Other guest');
      expect(JSON.parse(data)).toMatchObject({ timeline: [{ responsibleContactId: null }] });
    }
  });

  it('give a diet helper the diet record of one guest only, and the full report by right', async () => {
    const f = await newCouple();
    const { guestId, otherId } = await populate(f);
    const { weddingId, events } = f;
    await t.db.guest.update({
      where: { id: guestId },
      data: { tags: ['tag-secret'], logisticsNote: 'logistics-secret' },
    });
    const dish = await t.db.menuOption.create({
      data: { weddingId, eventId: events.banquet, label: { uk: 'dish-secret' } },
    });
    await t.db.eventResponse.updateMany({
      where: { guestId, eventId: events.banquet },
      data: { menuOptionId: dish.id },
    });
    const plan = await t.db.floorPlan.create({
      data: { weddingId, eventId: events.banquet, widthCm: 1000, heightCm: 1000 },
    });
    const table = await t.db.floorElement.create({
      data: {
        weddingId,
        planId: plan.id,
        type: 'round',
        x: 200,
        y: 200,
        w: 150,
        h: 150,
        seatCount: 8,
        tableLabel: 'table-secret',
      },
    });
    await t.db.seatAssignment.create({
      data: { weddingId, eventId: events.banquet, guestId, elementId: table.id, seatIndex: 0 },
    });
    await t.db.dayContact.create({
      data: {
        weddingId,
        guestId,
        name: 'contact-secret',
        role: 'parent',
        phoneE164: '+380670017655',
      },
    });

    const path = (id: string) => `${f.base}/privacy/guests/${id}/export`;
    const full = await ok(f.client.get<Record<string, unknown>>(path(guestId)));
    expect(full).toMatchObject({
      guest: { tags: ['tag-secret'], logisticsNote: 'logistics-secret' },
      household: { phone: '+380671234567', email: 'family@example.test' },
      seats: [{ element: { tableLabel: 'table-secret' } }],
      dayContacts: [{ name: 'contact-secret' }],
    });
    const { dayContacts: _contacts, ...withoutContacts } = full;

    const helper = await person(t, 'diet-report');
    await t.db.weddingMember.create({
      data: { userId: helper.userId, weddingId, role: 'helper', sections: ['dietary'] },
    });
    const grant = (sections: string[]) =>
      t.db.weddingMember.updateMany({
        where: { userId: helper.userId, weddingId },
        data: { sections },
      });
    const rawFor = async (id: string) => {
      const reply = await download(helper.client, path(id));
      return { status: reply.status, text: Buffer.from(reply.body).toString() };
    };
    const limited = async () => {
      const { status, text } = await rawFor(guestId);
      expect(status).toBe(200);
      expect(text).not.toMatch(
        new RegExp(
          [
            '380671234567',
            'family@example',
            'друзі з університету',
            'Чекаємо',
            'attending',
            'tag-secret',
            'logistics-secret',
            'dish-secret',
            'table-secret',
            'contact-secret',
            '380670017655',
            'Петро',
            otherId,
          ].join('|'),
        ),
      );
      const report = JSON.parse(text) as Record<string, Record<string, unknown>>;
      expect(Object.keys(report).sort()).toEqual(['consentLog', 'dietary', 'guest', 'history']);
      expect(report.guest).toEqual({ id: guestId, firstName: 'Марія', lastName: 'Шевчук' });
      expect(Object.keys(report.dietary!).sort()).toEqual([
        'consentAt',
        'consentLocale',
        'consentSource',
        'consentVersion',
        'text',
        'withdrawnAt',
      ]);
      expect(report.dietary!.text).toBe('арахіс');
      const history = report.history as unknown as Record<string, unknown>[];
      expect(history.length).toBeGreaterThan(0);
      for (const entry of history) {
        expect(Object.keys(entry).sort()).toEqual(['at', 'by', 'field', 'from', 'to']);
        expect(entry.field).toBe('dietary');
      }
      expect(report.consentLog!.changes).toEqual(history);
    };
    await limited();
    await grant(['dietary', 'timeline']);
    await limited();
    // Other guests of the household, and guests without a diet record, reveal nothing.
    expect((await rawFor(otherId)).status).toBe(404);
    expect((await f.client.get(path(otherId))).status).toBe(200);

    await grant(['dietary', 'guests']);
    expect(await ok(helper.client.get(path(guestId)))).toEqual(withoutContacts);
    await grant(['dietary']);
    await limited();
    for (const section of ['guests', 'invitation', 'seating', 'timeline', 'print']) {
      await grant([section]);
      const refused = await helper.client.get(path(guestId));
      expect([refused.status, errorCode(refused)]).toEqual([403, 'forbidden']);
    }

    const s = await studio(t);
    await t.db.weddingStudioLink.create({ data: { weddingId, studioId: s.studioId } });
    expect(await ok(s.client.get(path(guestId)))).toEqual(full);

    await grant(['dietary']);
    await t.db.guest.update({ where: { id: guestId }, data: { deletedAt: new Date() } });
    expect((await rawFor(guestId)).status).toBe(404);
  });

  it('pack the wedding as JSON, CSV and files', async () => {
    const f = await newCouple();
    const { key } = await populate(f);
    const reply = await download(f.client, `${f.base}/privacy/export`);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('content-disposition')).toContain('sensitive-delete-after');
    const files = unzip(Buffer.from(reply.body));
    const data = JSON.parse(files.get('data.json')!.toString()) as Record<string, unknown[]>;
    expect(data.guests).toHaveLength(2);
    expect(files.get('data.json')!.toString()).not.toContain('tokenHash');
    expect(files.get('csv/households.csv')!.toString()).toContain('family@example.test');
    expect(files.get('csv/dietaryNotes.csv')!.toString()).toContain('арахіс');
    const stored = [...files.keys()].find((name) => name.startsWith('files/'))!;
    expect(files.get(stored)).toEqual(await storage.get(key));
    expect(
      await t.db.exportJob.findFirst({ where: { weddingId: f.weddingId, kind: 'wedding_data' } }),
    ).toMatchObject({ containsSensitive: true });

    const account = await download(f.client, '/privacy/account/export');
    const packed = unzip(Buffer.from(account.body));
    expect(packed.get('account.json')!.toString()).not.toContain('passwordHash');
    expect([...packed.keys()]).toContain(`weddings/${f.weddingId}/data.json`);
  });

  it('give one guest their data with the consent record, and erase them on request', async () => {
    const f = await newCouple();
    const { household, guestId, otherId } = await populate(f);
    const path = `${f.base}/privacy/guests/${guestId}`;
    const reply = await download(f.client, `${path}/export`);
    const report = JSON.parse(Buffer.from(reply.body).toString()) as {
      consentLog: { current: { consentSource: string; consentAt: string } };
    };
    expect(report.consentLog.current.consentSource).toBe('guest');
    expect(report.consentLog.current.consentAt).toBeTruthy();

    const stranger = await newCouple();
    expect((await download(stranger.client, `${path}/export`)).status).toBe(404);

    await ok(f.client.post(`${path}/erase`, { confirm: true }), 204);
    expect(await t.db.guest.findUnique({ where: { id: guestId } })).toBeNull();
    expect(await t.db.dietaryNote.count({ where: { guestId } })).toBe(0);
    expect(await t.db.guest.count({ where: { id: otherId } })).toBe(1);
    const left = await t.db.household.findUniqueOrThrow({ where: { id: household.id } });
    expect(left.name).toBe('Петро');
    const traces = JSON.stringify([
      await t.db.responseRevision.findMany({ where: { householdId: household.id } }),
      await t.db.activityLog.findMany({ where: { weddingId: f.weddingId } }),
    ]);
    expect(traces).not.toContain('Марія Шевчук');
    expect(await t.db.deletionRequest.count({ where: { kind: 'guest', guestId } })).toBe(1);
  });
});

describe('deleting a wedding', () => {
  it('asks for the password, waits thirty days and can be called off', async () => {
    const f = await newCouple();
    const { key, guest } = await populate(f);
    const contact = await t.db.dayContact.create({
      data: { weddingId: f.weddingId, role: 'host', name: 'Host' },
    });
    expect(errorCode(await deleteWedding(f, 'wrong-password'))).toBe('validation_failed');

    const state = await ok(deleteWedding(f), 201);
    const wait = new Date(state.executeAt).getTime() - Date.now();
    expect(Math.round(wait / DAY)).toBe(30);
    expect((await privacyOf(f)).deletion).toEqual(state);
    await t.mailTo(await emailOf(f.userId), 2);

    await ok(keepWedding(f), 204);
    await run(later(31));
    expect(await t.db.wedding.count({ where: { id: f.weddingId } })).toBe(1);

    await ok(deleteWedding(f), 201);
    await run(later(29));
    expect(await storage.exists(key)).toBe(true);
    await previewIn(f, f.weddingId);
    expect(await previews({ weddingId: f.weddingId })).toBe(1);
    await run(later(31));
    expect(await t.db.wedding.count({ where: { id: f.weddingId } })).toBe(0);
    expect(await previews({ weddingId: f.weddingId })).toBe(0);
    expect(await t.db.guest.count({ where: { weddingId: f.weddingId } })).toBe(0);
    expect(await t.db.guestSession.count({ where: { weddingId: f.weddingId } })).toBe(0);
    expect(await t.db.dayContact.count({ where: { weddingId: f.weddingId } })).toBe(0);
    expect(await t.db.deletionRequest.count({ where: { dayContactId: contact.id } })).toBe(1);
    expect(await storage.exists(key)).toBe(false);
    expect((await guest.client.get(`/guest/${guest.publicId}`)).status).toBe(401);
  });

  it('is not for helpers', async () => {
    const f = await newCouple();
    const helper = await person(t, 'helper');
    await joinTeam(
      t,
      { client: f.client, userId: f.userId, email: await emailOf(f.userId) },
      weddingTeam(f.weddingId),
      helper,
      { kind: 'helper', sections: ['guests'] },
    );
    const reply = await helper.client.post(`${f.base}/privacy/deletion`, { password: PASSWORD });
    expect(errorCode(reply)).toBe('forbidden');
  });
});

const account = (client: Client) => ok(client.get<AccountPrivacyDto>('/privacy/account'));
const deleteAccount = (client: Client) =>
  client.post('/privacy/account/deletion', { password: PASSWORD });
const reason = (reply: Reply) =>
  (reply.body as { error: { details: { reason: string } } }).error.details.reason;

describe('deleting an account', () => {
  it('waits for the wedding of a sole owner, then removes account and sessions', async () => {
    const f = await newCouple();
    expect((await account(f.client)).blockers).toEqual([
      { reason: 'sole_owner', ids: [f.weddingId] },
    ]);
    const refused = await deleteAccount(f.client);
    expect([errorCode(refused), reason(refused)]).toEqual(['conflict', 'sole_owner']);

    await ok(deleteWedding(f), 201);
    await ok(deleteAccount(f.client), 201);
    await run(later(31));
    expect(await t.db.user.count({ where: { id: f.userId } })).toBe(0);
    expect(await t.db.session.count({ where: { userId: f.userId } })).toBe(0);
    expect(await t.db.wedding.count({ where: { id: f.weddingId } })).toBe(0);
    expect((await f.client.get('/privacy/account')).status).toBe(401);
  });

  it('leaves the wedding to the partner', async () => {
    const f = await newCouple();
    const partner = await person(t, 'partner');
    const me = { client: f.client, userId: f.userId, email: await emailOf(f.userId) };
    await joinTeam(t, me, weddingTeam(f.weddingId), partner, { kind: 'couple' });
    await previewIn(partner, f.weddingId);
    await previewIn(f, f.weddingId);
    await ok(deleteAccount(partner.client), 201);
    await run(later(31));
    expect(await t.db.user.count({ where: { id: partner.userId } })).toBe(0);
    expect(await previews({ userId: partner.userId })).toBe(0);
    expect(await previews({ userId: f.userId })).toBe(1);
    expect(await t.db.wedding.count({ where: { id: f.weddingId } })).toBe(1);
    expect(await t.db.teamInvite.count({ where: { email: partner.email } })).toBe(0);
  });

  it('can be called off', async () => {
    const who = await person(t, 'leaver');
    await ok(deleteAccount(who.client), 201);
    expect((await account(who.client)).deletion).not.toBeNull();
    await ok(who.client.request('DELETE', '/privacy/account/deletion'), 204);
    await run(later(31));
    expect(await t.db.user.count({ where: { id: who.userId } })).toBe(1);
  });

  it('needs the subscription cancelled first, and takes a studio of one along', async () => {
    const s = await studio(t);
    expect((await account(s.client)).blockers).toEqual([
      { reason: 'subscription', ids: [s.studioId] },
    ]);
    await t.db.studioSubscription.updateMany({
      where: { studioId: s.studioId },
      data: { status: 'canceled' },
    });
    await storage.put(`studios/${s.studioId}/logo/x.png`, Buffer.from('logo'), 'image/png');
    await ok(deleteAccount(s.client), 201);
    await run(later(31));
    expect(await t.db.studio.count({ where: { id: s.studioId } })).toBe(0);
    expect(await t.db.user.count({ where: { id: s.userId } })).toBe(0);
    expect(await storage.exists(`studios/${s.studioId}/logo/x.png`)).toBe(false);
  });

  it('is called off when something changed during the wait', async () => {
    const who = await person(t, 'owner');
    await ok(deleteAccount(who.client), 201);
    const wedding = await ok(
      who.client.post<{ id: string }>('/weddings', {
        partner1Name: 'A',
        partner2Name: 'B',
        date: '2030-06-15',
        city: 'Kyiv',
        locales: ['uk'],
        defaultLocale: 'uk',
      }),
      201,
    );
    await run(later(31));
    expect(await t.db.user.count({ where: { id: who.userId } })).toBe(1);
    expect(await t.db.wedding.count({ where: { id: wedding.id } })).toBe(1);
    expect((await account(who.client)).deletion).toBeNull();
  });
});

describe('retention', () => {
  it('writes to the couple with an export offer, two weeks later removes the data', async () => {
    const f = await newCouple();
    const { household, guestId, key } = await populate(f);
    const { weddingId } = f;
    const vendor = await t.db.vendor.create({ data: { weddingId, name: 'Vendor' } });
    await t.db.dayContact.createMany({
      data: [
        { weddingId, name: 'Manual', role: 'other' },
        { weddingId, vendorId: vendor.id, name: 'Vendor', role: 'venue' },
        { weddingId, guestId, name: 'Guest', role: 'parent' },
        { weddingId, guestId, name: 'Later', role: 'parent', createdAt: later(16) },
      ],
    });
    const email = await emailOf(f.userId);
    // Sets the wedding so that the data is due to go in exactly two weeks.
    const date = addMonths(addDays(todayIn('UTC', new Date()), 14), -6);
    await t.db.wedding.update({ where: { id: f.weddingId }, data: { date: toDbDate(date) } });
    const retention = t.app.get(Retention);
    const notices = async () =>
      (await readFileMail(t.mailDir, email)).filter((m) => m.text.includes('/settings'));

    await retention.run(new Date());
    await retention.run(new Date());
    expect(await notices()).toHaveLength(1);
    expect((await privacyOf(f)).retention.noticeSentAt).not.toBeNull();
    await retention.run(later(12));
    expect(await t.db.dietaryNote.count({ where: { guestId } })).toBe(1);

    await storedPreview(weddingId, f.userId);
    await retention.run(later(15));
    expect(await previews({ weddingId })).toBe(0);
    const remaining = await t.db.dayContact.findMany({ where: { weddingId } });
    expect(remaining.map((c) => c.name).sort()).toEqual(['Later', 'Manual', 'Vendor']);
    expect(await t.db.deletionRequest.count({ where: { weddingId, kind: 'day_contact' } })).toBe(1);
    expect(await t.db.dietaryNote.count({ where: { weddingId: f.weddingId } })).toBe(0);
    expect(await t.db.householdMessage.count({ where: { weddingId: f.weddingId } })).toBe(0);
    expect(await t.db.household.findUniqueOrThrow({ where: { id: household.id } })).toMatchObject({
      phoneE164: null,
      email: null,
      note: null,
      name: 'Шевчук Марія',
    });
    expect(await t.db.guest.count({ where: { weddingId: f.weddingId } })).toBe(2);
    // Pictures of the site are not guest data.
    expect(await storage.exists(key)).toBe(true);
    expect((await privacyOf(f)).retention.purgedAt).not.toBeNull();
    expect(
      await t.db.deletionRequest.count({ where: { kind: 'retention', weddingId: f.weddingId } }),
    ).toBe(1);
  });
});

describe('after a restore', () => {
  it('deletes again what the journal says was deleted, and brings back requests', async () => {
    const gone = await newCouple();
    const kept = await newCouple();
    const erased = await populate(kept);
    const withdrawn = await populate(kept);
    const unaffected = await t.db.dayContact.create({
      data: {
        weddingId: kept.weddingId,
        guestId: withdrawn.guestId,
        name: 'Guest',
        role: 'parent',
      },
    });
    await ok(deleteWedding(gone), 201);
    await run(later(31));
    await ok(
      kept.client.post(`${kept.base}/privacy/guests/${erased.guestId}/erase`, { confirm: true }),
      204,
    );
    const { householdPublicId, householdVersion } = await withdrawn.guest.view();
    await ok(
      withdrawn.guest.client.post(`/guest/${withdrawn.guest.publicId}/dietary/withdraw`, {
        householdPublicId,
        householdVersion,
        guestId: withdrawn.guestId,
      }),
    );
    expect(await t.db.dayContact.count({ where: { id: unaffected.id } })).toBe(1);
    await ok(deleteWedding(kept), 201);
    await t.app.get(CronRegistry).runAll();
    expect((await journal().read()).map((e) => e.kind)).toEqual(
      expect.arrayContaining(['wedding', 'guest', 'dietary_withdrawal']),
    );

    // What an older backup would bring back: the deleted rows, without the journal rows.
    await t.db.deletionRequest.deleteMany({});
    await t.db.wedding.create({
      data: {
        id: gone.weddingId,
        publicId: gone.publicId,
        partner1Name: 'A',
        partner2Name: 'B',
        date: toDbDate('2030-06-15'),
        city: 'Kyiv',
        timezone: 'Europe/Kyiv',
        currency: 'UAH',
        locales: ['uk'],
        defaultLocale: 'uk',
        finderSlug: 'restored',
      },
    });
    await t.db.guest.create({
      data: {
        id: erased.guestId,
        weddingId: kept.weddingId,
        householdId: erased.household.id,
        firstName: 'Марія',
      },
    });
    await t.db.dietaryNote.update({
      where: { guestId: withdrawn.guestId },
      data: {
        text: 'арахіс',
        withdrawnAt: null,
        consentAt: new Date(Date.now() - DAY),
      },
    });

    // A backup never holds previews, but one made since must not survive the replay either.
    await storedPreview(gone.weddingId, kept.userId);

    const result = await t.app.get(Replay).run();
    expect(result.executed).toBeGreaterThanOrEqual(3);
    expect(await t.db.wedding.count({ where: { id: gone.weddingId } })).toBe(0);
    expect(await previews({ weddingId: gone.weddingId })).toBe(0);
    expect(await t.db.guest.count({ where: { id: erased.guestId } })).toBe(0);
    expect(
      await t.db.dietaryNote.findUniqueOrThrow({ where: { guestId: withdrawn.guestId } }),
    ).toMatchObject({ text: null });
    expect(await t.db.dayContact.count({ where: { id: unaffected.id } })).toBe(1);
    expect((await privacyOf(kept)).deletion).not.toBeNull();
    // A second run finds nothing left to do.
    await t.app.get(Replay).run();
    expect(await t.db.wedding.count({ where: { id: kept.weddingId } })).toBe(1);
  });
});

describe('a replay that meets both outcomes or several requests', () => {
  const request = (weddingId: string, change: object = {}) => ({
    id: crypto.randomUUID(),
    kind: 'wedding' as const,
    userId: null,
    weddingId,
    studioId: null,
    guestId: null,
    dayContactId: null,
    requestedByUserId: null,
    requestedAt: later(-31),
    executeAt: later(29),
    cancelledAt: null,
    executedAt: null,
    ...change,
  });
  const stored = async (id: string) => (await journal().read()).find((entry) => entry.id === id);

  it.each(['the journal', 'the database'])(
    'erases a wedding that %s knows as executed and the other as cancelled',
    async (where) => {
      const f = await newCouple();
      const executedAt = later(-1);
      const executed = request(f.weddingId, { executeAt: executedAt, executedAt });
      const cancelled = { ...executed, executedAt: null, cancelledAt: later(-20) };
      const [known, row] = where === 'the journal' ? [executed, cancelled] : [cancelled, executed];
      await journal().merge([known]);
      await t.db.deletionRequest.create({ data: row });
      await t.app.get(Replay).run();
      expect(await t.db.wedding.count({ where: { id: f.weddingId } })).toBe(0);
      const outcome = { executedAt, cancelledAt: null };
      expect(
        await t.db.deletionRequest.findUniqueOrThrow({ where: { id: executed.id } }),
      ).toMatchObject(outcome);
      expect(await stored(executed.id)).toMatchObject(outcome);
    },
  );

  it('settles requests before it brings back a pending one for the same wedding', async () => {
    const f = await newCouple();
    const current = request(f.weddingId, { requestedAt: later(-2) });
    const earlier = request(f.weddingId, { requestedAt: later(-5) });
    await t.db.deletionRequest.create({ data: current });
    const cancelledAt = later(-1);
    await journal().merge([{ ...current, cancelledAt }, earlier]);
    await t.app.get(Replay).run();
    expect(
      await t.db.deletionRequest.findUniqueOrThrow({ where: { id: current.id } }),
    ).toMatchObject({ cancelledAt });
    expect(
      await t.db.deletionRequest.findUniqueOrThrow({ where: { id: earlier.id } }),
    ).toMatchObject({ cancelledAt: null, executedAt: null });
    expect(await t.db.wedding.count({ where: { id: f.weddingId } })).toBe(1);
  });

  it('stops on two pending requests for one wedding', async () => {
    const f = await newCouple();
    const waiting = request(f.weddingId);
    await t.db.deletionRequest.create({ data: waiting });
    await journal().merge([request(f.weddingId)]);
    await expect(t.app.get(Replay).run()).rejects.toMatchObject({ name: 'ReplayConflict' });
    // Leave a journal that later replays can follow.
    await t.db.deletionRequest.delete({ where: { id: waiting.id } });
  });
});

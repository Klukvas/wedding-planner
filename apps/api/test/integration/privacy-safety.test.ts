/** The right to delete, retention when mail fails, and what deletion must not leave behind. */
import { inflateRawSync } from 'node:zlib';
import { addDays, addMonths, toDbDate, todayIn } from '@wp/core/time';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { WeddingAccessService } from '../../src/access/wedding-access.js';
import { REPORTER } from '../../src/infra/tokens.js';
import { Mailer } from '../../src/mail/mailer.js';
import { DeletionService } from '../../src/modules/privacy/deletion.service.js';
import { Retention } from '../../src/modules/privacy/retention.js';
import type { ErrorReporter } from '../../src/providers/sentry.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import { addHousehold, couple, ok, type Fixture } from './fixtures.js';
import { startTestApp, type Client, type TestApp } from './harness.js';
import { join as joinTeam, lapse, person, studio, studioWedding } from './studio-fixtures.js';
import { weddingTeam } from './studio-fixtures.js';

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
  return couple(t, `psafety${serial}@example.test`);
};
const run = (now: Date) => t.app.get(DeletionService).executeDue(now);
const household = (f: Fixture) =>
  addHousehold(f, {
    name: 'Шевчук Марія',
    phone: '+380671234567',
    email: 'family@example.test',
    note: 'друзі',
    guests: [{ firstName: 'Марія' }, { firstName: 'Петро' }],
    events: [f.events.ceremony],
  });

async function exportOf(client: Client, path: string) {
  const response = await fetch(`${t.url}/api/v1${path}`, {
    headers: { cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
  });
  const bytes = Buffer.from(await response.arrayBuffer());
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

/** A printed seating list, as the worker would have stored it. */
async function printed(weddingId: string, name: string) {
  const storageKey = `weddings/${weddingId}/exports/${name}.pdf`;
  await storage.put(storageKey, Buffer.from('Марія'), 'application/pdf');
  const file = await t.db.storedFile.create({
    data: {
      weddingId,
      purpose: 'export',
      storageKey,
      mimeType: 'application/pdf',
      sizeBytes: 10,
      expiresAt: later(7),
    },
  });
  await t.db.exportJob.create({
    data: { weddingId, kind: 'seating_list', status: 'done', fileId: file.id },
  });
  return storageKey;
}

it('rechecks export permissions when the guard saw an earlier membership', async () => {
  const f = await newCouple();
  const { weddingId, userId, client } = f;
  const guestId = (await household(f)).guests[0]!.id;
  await t.db.dayContact.create({ data: { weddingId, guestId, name: 'Restricted', role: 'host' } });
  await t.db.dietaryNote.create({
    data: {
      weddingId,
      guestId,
      text: 'арахіс',
      consentAt: new Date(),
      consentVersion: '1',
      consentSource: 'couple',
    },
  });
  const access = t.app.get(WeddingAccessService);
  const old = await access.load(weddingId, userId);
  await t.db.weddingMember.update({
    where: { weddingId_userId: { weddingId, userId } },
    data: { role: 'helper', sections: ['dietary'] },
  });
  const load = vi.spyOn(access, 'load');
  onTestFinished(() => load.mockRestore());
  load.mockResolvedValueOnce(old);
  const report = await ok(
    client.get<Record<string, unknown>>(f.base + '/privacy/guests/' + guestId + '/export'),
  );
  expect(report).toMatchObject({ dietary: { text: 'арахіс' } });
  for (const key of ['household', 'responses', 'seats', 'dayContacts']) {
    expect(report).not.toHaveProperty(key);
  }
  load.mockResolvedValueOnce(old);
  expect((await client.get(f.base + '/privacy/export')).status).toBe(403);
  const account = await exportOf(client, '/privacy/account/export');
  expect(account.has('weddings/' + weddingId + '/data.json')).toBe(false);
});

it.each(['guest', 'wedding', 'account'])(
  'keeps %s export data in the access snapshot',
  async (kind) => {
    const f = await newCouple();
    const { weddingId, client } = f;
    const guestId = (await household(f)).guests[0]!.id;
    const { id } = await t.db.dayContact.create({
      data: { weddingId, guestId, name: 'Before', role: 'host' },
    });
    const access = t.app.get(WeddingAccessService);
    const original = access.load.bind(access);
    const load = vi.spyOn(access, 'load').mockImplementation(async (wedding, user, tx) => {
      const current = await original(wedding, user, tx);
      if (tx && wedding === weddingId) {
        await t.db.dayContact.update({ where: { id }, data: { name: 'After' } });
      }
      return current;
    });
    onTestFinished(() => load.mockRestore());
    if (kind === 'guest') {
      expect(await ok(client.get(f.base + '/privacy/guests/' + guestId + '/export'))).toMatchObject(
        {
          dayContacts: [{ name: 'Before' }],
        },
      );
    } else {
      const account = kind === 'account';
      const files = await exportOf(
        client,
        account ? '/privacy/account/export' : f.base + '/privacy/export',
      );
      const data = files.get(account ? 'weddings/' + weddingId + '/data.json' : 'data.json')!;
      expect(JSON.parse(data.toString())).toMatchObject({ dayContacts: [{ name: 'Before' }] });
    }
    expect(await t.db.dayContact.findUniqueOrThrow({ where: { id } })).toMatchObject({
      name: 'After',
    });
  },
);

describe('a lapsed studio', () => {
  it('can still delete its couple-less weddings and then the account', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    await lapse(t, s.studioId);
    const base = `/weddings/${weddingId}`;
    await ok(s.client.post(`${base}/privacy/deletion`, { password: PASSWORD }), 201);
    await ok(s.client.post('/privacy/account/deletion', { password: PASSWORD }), 201);
    await run(later(31));
    expect(await t.db.wedding.count({ where: { id: weddingId } })).toBe(0);
    expect(await t.db.studio.count({ where: { id: s.studioId } })).toBe(0);
    expect(await t.db.user.count({ where: { id: s.userId } })).toBe(0);
  });
});

describe('retention while mail is refused', () => {
  it('keeps the data for two weeks after the first attempt, then removes it', async () => {
    const f = await newCouple();
    const { id } = await household(f);
    const date = addMonths(addDays(todayIn('UTC', new Date()), -30), -6);
    await t.db.wedding.update({ where: { id: f.weddingId }, data: { date: toDbDate(date) } });
    const mail = vi.spyOn(t.app.get(Mailer), 'sendNow').mockRejectedValue(new Error('refused'));
    const alerts = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
    onTestFinished(() => {
      mail.mockRestore();
      alerts.mockRestore();
    });
    const retention = t.app.get(Retention);
    const phone = async () => (await t.db.household.findUniqueOrThrow({ where: { id } })).phoneE164;
    const reported = () =>
      alerts.mock.calls.filter(([e]) => (e as Error).message.includes(f.weddingId)).length;

    await retention.run(new Date());
    await retention.run(new Date());
    expect(reported()).toBe(1);
    await retention.run(later(13));
    expect(await phone()).not.toBeNull();
    await retention.run(later(15));
    expect(await phone()).toBeNull();
    const wedding = await t.db.wedding.findUniqueOrThrow({ where: { id: f.weddingId } });
    // Never claimed as delivered.
    expect(wedding.retentionNoticeAt).toBeNull();
    expect(wedding.purgedAt).not.toBeNull();
  });
});

describe('erasing a guest', () => {
  it('removes the stored exports that name them', async () => {
    const f = await newCouple();
    const { guests } = await household(f);
    const key = await printed(f.weddingId, 'seating');
    const other = await newCouple();
    const untouched = await printed(other.weddingId, 'seating');
    await t.db.exportJob.create({
      data: { weddingId: f.weddingId, kind: 'place_cards', status: 'running' },
    });
    await ok(
      f.client.post(`${f.base}/privacy/guests/${guests[0]!.id}/erase`, { confirm: true }),
      204,
    );
    expect(await storage.exists(key)).toBe(false);
    expect(await storage.exists(untouched)).toBe(true);
    expect(
      await t.db.exportJob.count({
        where: { weddingId: f.weddingId, kind: { in: ['seating_list', 'place_cards'] } },
      }),
    ).toBe(0);
  });
});

describe('a wedding export', () => {
  it('holds the AI texts, the day plan with its links, invitations and studio links', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const event = await t.db.event.create({
      data: {
        weddingId,
        kind: 'banquet',
        date: toDbDate('2030-06-15'),
        startTime: '16:00',
      },
    });
    await t.db.aiGeneration.create({
      data: {
        weddingId,
        kind: 'design',
        status: 'done',
        inputHash: 'h',
        input: { wishes: 'sage and linen' },
        output: { invitation: 'Come and celebrate with us' },
        provider: 'fake',
      },
    });
    await t.db.timelineItem.create({
      data: { weddingId, eventId: event.id, startTime: '16:00', title: 'First dance' },
    });
    const contact = await t.db.dayContact.create({
      data: { weddingId, role: 'music', name: 'Band' },
    });
    const share = await t.db.timelineShare.create({
      data: {
        weddingId,
        label: 'For the band',
        tokenHash: 'secret-hash',
        keyVersion: 1,
        role: 'other',
        blocks: ['contacts'],
        contacts: { create: { contactId: contact.id } },
      },
    });
    await t.db.teamInvite.create({
      data: {
        kind: 'helper',
        email: 'aunt@example.test',
        weddingId,
        tokenHash: 'other-secret-hash',
        expiresAt: later(14),
      },
    });
    const gone = await printed(weddingId, 'gone');
    await t.db.storedFile.update({
      where: { storageKey: gone },
      data: { deletedAt: new Date() },
    });

    const files = await exportOf(s.client, `/weddings/${weddingId}/privacy/export`);
    const text = files.get('data.json')!.toString();
    for (const part of [
      'Come and celebrate with us',
      'First dance',
      'For the band',
      'aunt@example.test',
      'Весільна Студія',
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('secret-hash');
    expect(JSON.parse(text)).toMatchObject({
      timelineShareContacts: [{ shareId: share.id, contactId: contact.id }],
    });
    const csv = files.get('csv/timelineShareContacts.csv')!.toString();
    expect(csv).toContain(share.id);
    expect(csv).toContain(contact.id);
    await t.db.dayContact.delete({ where: { id: contact.id } });
    const erased = await exportOf(s.client, `/weddings/${weddingId}/privacy/export`);
    expect(JSON.parse(erased.get('data.json')!.toString())).toMatchObject({
      timelineShareContacts: [],
    });
    expect(erased.has('csv/timelineShareContacts.csv')).toBe(false);
    expect([...files.keys()].filter((name) => name.startsWith('files/'))).toEqual([]);
  });
});

describe('after deletion', () => {
  it('leaves no contact address of a former studio owner', async () => {
    const s = await studio(t, null);
    const next = await person(t, 'successor');
    await t.db.studioMember.create({
      data: { studioId: s.studioId, userId: next.userId, role: 'owner' },
    });
    await ok(s.client.post('/privacy/account/deletion', { password: PASSWORD }), 201);
    await run(later(31));
    expect(await t.db.user.count({ where: { id: s.userId } })).toBe(0);
    const left = await t.db.studio.findUniqueOrThrow({ where: { id: s.studioId } });
    expect(left.contactEmail).toBeNull();
  });

  it('empties the stored provider events that name the wedding or the account', async () => {
    const f = await newCouple();
    const partner = await person(t, 'partner');
    const me = await t.db.user.findUniqueOrThrow({ where: { id: f.userId } });
    await joinTeam(
      t,
      { client: f.client, userId: f.userId, email: me.email },
      weddingTeam(f.weddingId),
      partner,
      { kind: 'couple' },
    );
    const store = (eventId: string, metadata: object) =>
      t.db.webhookEvent.create({
        data: {
          provider: 'fake',
          eventId,
          eventType: 'checkout.completed',
          payload: { metadata },
          occurredAt: new Date(),
        },
      });
    await store('of-partner', { userId: partner.userId });
    await store('of-wedding', { weddingId: f.weddingId });
    const payload = async (eventId: string) =>
      (await t.db.webhookEvent.findFirstOrThrow({ where: { eventId } })).payload;

    await ok(partner.client.post('/privacy/account/deletion', { password: PASSWORD }), 201);
    await run(later(31));
    expect(await payload('of-partner')).toEqual({});
    expect(await payload('of-wedding')).not.toEqual({});
    await ok(f.client.post(`${f.base}/privacy/deletion`, { password: PASSWORD }), 201);
    await run(later(31));
    expect(await payload('of-wedding')).toEqual({});
  });

  it('keeps no contacts of households the couple deleted a month ago', async () => {
    const f = await newCouple();
    const { id, guests } = await household(f);
    await t.db.household.update({ where: { id }, data: { deletedAt: new Date() } });
    await t.db.guest.updateMany({ where: { householdId: id }, data: { deletedAt: new Date() } });
    await t.db.dietaryNote.create({
      data: {
        weddingId: f.weddingId,
        guestId: guests[0]!.id,
        text: 'арахіс',
        consentAt: new Date(),
        consentVersion: '1',
        consentSource: 'couple',
        consentLocale: 'uk',
      },
    });
    const read = () => t.db.household.findUniqueOrThrow({ where: { id } });
    await t.app.get(Retention).run(later(29));
    expect((await read()).email).not.toBeNull();
    await t.app.get(Retention).run(later(31));
    expect(await read()).toMatchObject({ phoneE164: null, email: null, note: null });
    expect(await t.db.dietaryNote.count({ where: { weddingId: f.weddingId } })).toBe(0);
  });
});

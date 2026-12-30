import { reminderBoardSchema, type ReminderBoardDto } from '@wp/core/contracts/reminders';
import { addDays, resolveLocal, toDbDate, todayIn } from '@wp/core/time';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mailStrings } from '../../src/mail/messages.js';
import { RemindersService } from '../../src/modules/reminders/reminders.service.js';
import { readFileMail } from '../../src/providers/mail/file.js';
import { MAIL, MailOutcomeUnknown, type MailProvider } from '../../src/providers/mail/mail.js';
import {
  addHousehold,
  couple,
  linkOf,
  ok,
  verifyEmail,
  wizardInput,
  type Fixture,
} from './fixtures.js';
import { startTestApp, type TestApp, type TestAppOptions } from './harness.js';

const ZONE = 'Europe/Kyiv';
const at = (date: string, time: string) => resolveLocal(date, time, ZONE);

let t: TestApp;
let reminders: RemindersService;
let serial = 0;

function useApp(options?: TestAppOptions) {
  beforeAll(async () => {
    t = await startTestApp(options);
    reminders = t.app.get(RemindersService);
  });
  afterAll(() => t.close());
}

/** A wedding with its own couple; the deadline was set long before. */
async function wedding(deadline: string) {
  serial += 1;
  const email = `couple${serial}@example.test`;
  const f = await couple(t, email);
  await setDeadline(f, deadline, new Date('2029-01-01T00:00:00Z'));
  return { ...f, email };
}

const setDeadline = (f: Fixture, deadline: string, setAt: Date) =>
  t.db.wedding.update({
    where: { id: f.weddingId },
    data: {
      date: toDbDate('2030-12-20'),
      rsvpDeadline: toDbDate(deadline),
      rsvpDeadlineSetAt: setAt,
    },
  });

/** Invited long ago, with a link. */
async function invited(f: Fixture, name: string, extra: Record<string, unknown> = {}) {
  const household = await addHousehold(f, {
    guests: [{ firstName: name, lastName: 'Коваль' }],
    ...extra,
  });
  await linkOf(f, household.id);
  await t.db.household.update({
    where: { id: household.id },
    data: { sentAt: new Date('2029-02-01T00:00:00Z') },
  });
  return household.id;
}

/** The scan looks at every wedding, so each case leaves its own behind as answered. */
const settle = (f: Fixture) =>
  t.db.wedding.update({ where: { id: f.weddingId }, data: { rsvpDeadlineSetAt: null } });

const mails = (address: string) => readFileMail(t.mailDir, address);
const reminderRows = (householdId: string) =>
  t.db.deliveryLog.findMany({ where: { householdId, purpose: 'reminder' } });

describe('reminder timing', () => {
  useApp();

  // The clocks of Kyiv move on 31 March and 27 October 2030.
  it.each([
    ['2030-04-14', '2030-03-31', '2030-04-11'],
    ['2030-11-10', '2030-10-27', '2030-11-07'],
  ])('sends at 10:00 wedding time across DST (%s)', async (deadline, first, second) => {
    const f = await wedding(deadline);
    const address = `dst-${serial}@example.test`;
    await invited(f, 'Анна', { email: address });

    await reminders.scan(at(first, '09:59'));
    expect(await mails(address)).toHaveLength(0);
    await reminders.scan(at(first, '10:00'));
    expect(await mails(address)).toHaveLength(1);
    await reminders.scan(at(first, '12:00'));
    await reminders.scan(at(second, '09:59'));
    expect(await mails(address)).toHaveLength(1);
    await reminders.scan(at(second, '10:00'));
    expect(await mails(address)).toHaveLength(2);
    await reminders.scan(at(deadline, '12:00'));
    expect(await mails(address)).toHaveLength(2);
    await settle(f);
  });

  it('is a new message after the deadline moves', async () => {
    const f = await wedding('2030-05-20');
    const address = 'moved@example.test';
    const id = await invited(f, 'Богдан', { email: address });
    await reminders.scan(at('2030-05-06', '10:30'));
    expect(await mails(address)).toHaveLength(1);

    await setDeadline(f, '2030-05-24', at('2030-05-07', '09:00'));
    await reminders.scan(at('2030-05-10', '10:30'));
    await reminders.scan(at('2030-05-10', '10:45'));
    expect(await mails(address)).toHaveLength(2);
    expect(await reminderRows(id)).toHaveLength(2);
    await settle(f);
  });
});

describe('who is reminded', () => {
  useApp();

  it('leaves out answered, revoked, deleted, opted-out and never invited households', async () => {
    const f = await wedding('2030-06-20');
    const due = await invited(f, 'Віра', { email: 'due@example.test' });
    const answered = await invited(f, 'Галина', { email: 'answered@example.test' });
    const revoked = await invited(f, 'Дана', { email: 'revoked@example.test' });
    const deleted = await invited(f, 'Єва', { email: 'deleted@example.test' });
    const optedOut = await invited(f, 'Жанна', { email: 'optedout@example.test' });
    await addHousehold(f, {
      guests: [{ firstName: 'Зоя', lastName: 'Коваль' }],
      email: 'uninvited@example.test',
    });
    const silent = await invited(f, 'Ірина', { phone: '+380671112233' });
    const update = (id: string, data: object) => t.db.household.update({ where: { id }, data });
    await update(answered, { respondedAt: new Date() });
    await ok(f.client.request('DELETE', `${f.base}/households/${revoked}/invite-link`));
    await update(deleted, { deletedAt: new Date() });
    await update(optedOut, { emailOptOutAt: new Date() });

    const now = at('2030-06-06', '11:00');
    await reminders.scan(now);
    await reminders.scan(now);
    const delivered = await mails('due@example.test');
    expect(delivered).toHaveLength(1);
    const { source, policy } = mailStrings('uk').guestPrivacy;
    for (const body of [delivered[0]!.text, delivered[0]!.html]) {
      expect(body).toContain(source);
      expect(body).not.toContain(policy);
    }
    for (const name of ['answered', 'revoked', 'deleted', 'optedout', 'uninvited']) {
      expect(await mails(`${name}@example.test`), name).toHaveLength(0);
    }
    expect((await reminderRows(due)).map((r) => r.status)).toEqual(['sent']);

    // The couple hears once that the list is ready.
    const notices = (await mails(f.email)).filter((m) => m.text.includes('/send'));
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).not.toContain(source);
    expect(notices[0]!.html).not.toContain(source);
    expect(notices[0]!.headers!['List-Unsubscribe']).toContain('/public/unsubscribe/');

    const board = reminderBoardSchema.parse(
      await ok(f.client.get<ReminderBoardDto>(`${f.base}/reminders`)),
    );
    expect(board).toMatchObject({ deadline: '2030-06-20', unanswered: 3 });
    // Opting out of mail does not stop the couple from writing in a messenger.
    expect(board.households.map((h) => [h.householdId, h.reason])).toEqual([
      [optedOut, 'opted_out'],
      [silent, 'no_email'],
    ]);
    expect(board.households[1]!.links!.whatsapp).toContain('wa.me/380671112233');
    await settle(f);
  });

  it('lists a bounced address for the messengers and stops retrying', async () => {
    const f = await wedding('2030-07-20');
    const id = await invited(f, 'Кіра', { email: 'bounced@example.test' });
    const provider = t.app.get<MailProvider>(MAIL);
    const send = provider.send.bind(provider);
    const refused = vi.spyOn(provider, 'send').mockImplementation((message) => {
      if (message.to === 'bounced@example.test') return Promise.reject(new Error('refused'));
      return send(message);
    });
    const tries = () => refused.mock.calls.filter(([m]) => m.to === 'bounced@example.test').length;
    for (let i = 0; i < 8; i += 1) await reminders.scan(at('2030-07-06', `1${i}:00`));
    expect(tries()).toBe(5);
    refused.mockRestore();
    expect((await reminderRows(id)).map((r) => r.status)).toEqual(['failed']);
    const board = reminderBoardSchema.parse(await ok(f.client.get(`${f.base}/reminders`)));
    expect(board.households.map((h) => h.reason)).toEqual(['email_failed']);
    await settle(f);
  });

  it('keeps the same reminder and deadline keys across uncertain scans, up to five claims', async () => {
    const f = await wedding('2030-09-20');
    const address = 'uncertain@example.test';
    const id = await invited(f, 'Ірина', { email: address });
    const spy = vi
      .spyOn(t.app.get<MailProvider>(MAIL), 'send')
      .mockRejectedValue(new MailOutcomeUnknown());
    try {
      for (let i = 0; i < 6; i++) await reminders.scan(at('2030-09-06', `1${i}:00`));
      for (const to of [address, f.email]) {
        const keys = spy.mock.calls.filter(([m]) => m.to === to).map(([m]) => m.idempotencyKey);
        expect(keys).toHaveLength(5);
        expect(new Set(keys).size).toBe(1);
        expect(await t.db.notificationLog.findUnique({ where: { key: keys[0] } })).toMatchObject({
          status: 'pending',
          attempts: 5,
        });
      }
      expect(await reminderRows(id)).toMatchObject([
        { status: 'failed', errorCode: 'send_failed' },
      ]);
    } finally {
      spy.mockRestore();
      await settle(f);
    }
  });

  it('writes nothing to the couple who switched deadline mail off', async () => {
    const f = await wedding('2030-08-20');
    await invited(f, 'Лада');
    await ok(f.client.request('PUT', '/notifications/preferences', { deadline: false }));
    await reminders.scan(at('2030-08-06', '11:00'));
    expect((await mails(f.email)).filter((m) => m.text.includes('/send'))).toHaveLength(0);
    await settle(f);
  });
});

describe('guest mail with published documents', () => {
  const edition = (locale: string) => ({
    termsVersion: 'terms-test',
    termsUrl: `https://documents.test/${locale}/terms`,
    privacyVersion: 'privacy-test',
    privacyUrl: `https://documents.test/${locale}/privacy`,
  });
  const documents = { uk: edition('uk'), pl: edition('pl'), en: edition('en') };
  useApp({ env: { FEATURE_LEGAL_DOCUMENTS: 'on' }, legalDocuments: documents });

  it('uses the household language for queued mail and automatic reminders', async () => {
    const client = t.client();
    const { termsVersion, privacyVersion } = documents.uk;
    const account = await ok(
      client.post<{ csrfToken: string; user: { id: string } }>('/auth/register', {
        name: 'Test Person',
        email: 'host@example.test',
        password: 'correct-horse-battery',
        locale: 'uk',
        acceptance: { locale: 'uk', termsVersion, privacyVersion },
      }),
      201,
    );
    client.csrf = account.csrfToken;
    await verifyEmail(t, account.user.id);
    const today = todayIn(ZONE, new Date());
    const wedding = await ok(
      client.post<{ id: string }>('/weddings', { ...wizardInput, date: addDays(today, 60) }),
      201,
    );
    const base = `/weddings/${wedding.id}`;
    const site = await ok(client.get<{ version: number }>(`${base}/site`));
    const shareText = 'Join us in the garden';
    await ok(
      client.patch(`${base}/site`, { version: site.version, content: { en: { shareText } } }),
    );
    const email = 'family@example.test';
    const family = await ok(
      client.post<{ id: string }>(`${base}/households`, {
        guests: [{ firstName: 'Alex' }],
        preferredLocale: 'en',
        email,
      }),
      201,
    );
    for (const purpose of ['invitation', 'reminder']) {
      await ok(client.post(`${base}/delivery/email`, { householdIds: [family.id], purpose }));
    }
    await vi.waitFor(
      async () => {
        expect(
          await t.db.deliveryLog.count({ where: { householdId: family.id, status: 'sent' } }),
        ).toBe(2);
      },
      { timeout: 15_000 },
    );
    await t.db.wedding.update({
      where: { id: wedding.id },
      data: { rsvpDeadline: toDbDate(addDays(today, 21)), rsvpDeadlineSetAt: new Date() },
    });
    await reminders.scan(at(addDays(today, 7), '10:30'));
    const delivered = await mails(email);
    expect(delivered).toHaveLength(3);
    expect(delivered.filter((mail) => mail.text.includes(shareText))).toHaveLength(1);
    const { source, policy } = mailStrings('en').guestPrivacy;
    for (const mail of delivered) {
      expect(mail.html).toContain(source);
      expect(mail.text).toContain(source);
      expect(mail.html).toContain(`href="${documents.en.privacyUrl}"`);
      expect(mail.text.split('\n')).toContain(`${policy}: ${documents.en.privacyUrl}`);
    }
  });
});

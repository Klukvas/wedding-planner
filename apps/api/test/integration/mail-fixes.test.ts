/** Regressions of the delivery, reminder and notification review. */
import { reminderBoardSchema } from '@wp/core/contracts/reminders';
import { sendBoardSchema, sendEmailResultSchema } from '@wp/core/contracts/delivery';
import { resolveLocal, toDbDate } from '@wp/core/time';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Queues } from '../../src/infra/queues.js';
import { Mailer } from '../../src/mail/mailer.js';
import { EmailDelivery } from '../../src/modules/delivery/email-delivery.js';
import { DigestService } from '../../src/modules/notifications/digest.service.js';
import { RemindersService } from '../../src/modules/reminders/reminders.service.js';
import { readFileMail } from '../../src/providers/mail/file.js';
import {
  MAIL,
  MailRateLimited,
  MailOutcomeUnknown,
  type MailMessage,
  type MailProvider,
} from '../../src/providers/mail/mail.js';
import { addHousehold, couple, linkOf, nextIp, ok, openLink, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

const ZONE = 'Europe/Kyiv';
const at = (date: string, time: string) => resolveLocal(date, time, ZONE);
const RATE = 5;

let t: TestApp;
let provider: MailProvider;
let serial = 0;
beforeAll(async () => {
  t = await startTestApp({ env: { MAIL_RATE_PER_SECOND: String(RATE) } });
  provider = t.app.get<MailProvider>(MAIL);
});
afterAll(() => t.close());
// A failed case must not leave its stand-in provider to the next one.
afterEach(() => vi.restoreAllMocks());

async function wedding(deadline = '2030-06-20') {
  serial += 1;
  const email = `fix${serial}@example.test`;
  const f = await couple(t, email);
  await t.db.wedding.update({
    where: { id: f.weddingId },
    data: {
      date: toDbDate('2030-12-20'),
      rsvpDeadline: toDbDate(deadline),
      rsvpDeadlineSetAt: new Date('2029-01-01T00:00:00Z'),
    },
  });
  return { ...f, email };
}

/** Scans look at every wedding, so each case takes its own out afterwards. */
const settle = async (f: Fixture) => {
  await t.db.wedding.update({ where: { id: f.weddingId }, data: { rsvpDeadlineSetAt: null } });
  await t.db.responseRevision.deleteMany({ where: { weddingId: f.weddingId } });
};

async function invited(f: Fixture, name: string, extra: object = {}, sentAt = '2029-02-01') {
  const household = await addHousehold(f, {
    guests: [{ firstName: name, lastName: 'Коваль' }],
    ...extra,
  });
  await linkOf(f, household.id);
  await t.db.household.update({
    where: { id: household.id },
    data: { sentAt: new Date(`${sentAt}T00:00:00Z`) },
  });
  return household;
}

const mails = (address: string) => readFileMail(t.mailDir, address);
const optional = async (address: string) =>
  (await mails(address)).filter((m) => m.headers?.['List-Unsubscribe']);
const letter = (to: string): MailMessage => ({ to, subject: 's', html: 'h', text: 't' });

async function answerAll(f: Fixture, householdId: string, when: Date) {
  const guest = await openLink(t, await linkOf(f, householdId));
  const view = await guest.view();
  await ok(
    guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
      householdPublicId: view.householdPublicId,
      householdVersion: view.householdVersion,
      idempotencyKey: `answer-${nextIp()}`,
      locale: 'uk',
      guests: view.guests.map((g) => ({
        guestId: g.id,
        responses: [{ eventId: f.events.ceremony, status: 'attending' }],
      })),
    }),
  );
  await t.db.responseRevision.updateMany({ where: { householdId }, data: { createdAt: when } });
}

describe('mail queue', () => {
  it('keeps to the configured rate', async () => {
    const times: number[] = [];
    const send = provider.send.bind(provider);
    vi.spyOn(provider, 'send').mockImplementation((message) => {
      if (message.to === 'rate@example.test') times.push(Date.now());
      return send(message);
    });
    for (let i = 0; i < RATE * 3; i += 1) {
      await t.app.get(Mailer).enqueue(letter('rate@example.test'));
    }
    await t.mailTo('rate@example.test', RATE * 3);
    expect(times.at(-1)! - times[0]!).toBeGreaterThanOrEqual(1500);
  });

  it('waits as the provider asks without using up attempts', async () => {
    let refusals = 7;
    const send = provider.send.bind(provider);
    vi.spyOn(provider, 'send').mockImplementation((message) => {
      if (message.to === 'busy@example.test' && refusals-- > 0) {
        return Promise.reject(new MailRateLimited(50));
      }
      return send(message);
    });
    await t.app.get(Mailer).enqueue(letter('busy@example.test'));
    await t.mailTo('busy@example.test');
    expect(refusals).toBeLessThan(0);
  });

  it('honours the wait on direct sends too', async () => {
    const send = vi.spyOn(provider, 'send').mockRejectedValueOnce(new MailRateLimited(20));
    await t.app.get(Mailer).sendNow(letter('direct@example.test'));
    expect(await mails('direct@example.test')).toHaveLength(1);
    const ids = send.mock.calls.map(([message]) => message.idempotencyKey);
    expect(ids[0]).toBeTruthy();
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it('propagates a long rate limit without sleeping or retrying', async () => {
    const limit = new MailRateLimited(5001);
    const send = vi.spyOn(provider, 'send').mockRejectedValue(limit);
    await expect(t.app.get(Mailer).sendNow(letter('later@example.test'))).rejects.toBe(limit);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('stops a sealed job on an unknown outcome without using its retry budget', async () => {
    const send = vi.spyOn(provider, 'send').mockRejectedValue(new MailOutcomeUnknown());
    const add = vi.spyOn(t.app.get(Queues), 'add');
    await t.app.get(Mailer).enqueue(letter('unknown@example.test'));
    const id = await add.mock.results[0]!.value;
    await vi.waitFor(
      async () => expect(await t.redis.zscore('wp:mail:failed', id)).not.toBeNull(),
      { timeout: 5000 },
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(await t.redis.hget('wp:mail:' + id, 'atm')).toBe('1');
  });

  it('recovers a row whose job is retained as failed', async () => {
    const f = await wedding();
    const { id } = await invited(f, 'Анна', { email: 'retained@example.test' });
    const logId = randomUUID();
    const created = new Date(Date.now() - 3_600_000);
    await t.db.deliveryLog.create({
      data: {
        id: logId,
        weddingId: f.weddingId,
        householdId: id,
        channel: 'email',
        status: 'queued',
        createdAt: created,
      },
    });
    // A job under the delivery's id that fails for good and stays in the queue.
    await t.app
      .get(Queues)
      .add('mail', 'no-such-job', {}, { jobId: `delivery-${logId}`, attempts: 1 });
    await vi.waitFor(async () =>
      expect(await t.redis.zscore('wp:mail:failed', `delivery-${logId}`)).not.toBeNull(),
    );
    await t.app.get(EmailDelivery).recover(new Date());
    await t.mailTo('retained@example.test');
    await settle(f);
  });
});

describe('who to remind', () => {
  it('lists everyone who got no reminder by e-mail', async () => {
    const f = await wedding();
    // Invited after the first reminder date had passed, so no mail is due yet.
    const late = await invited(f, 'Богдан', { email: 'late@example.test' }, '2030-06-10');
    const due = await invited(f, 'Віра', { email: 'ontime@example.test' });
    const reminders = t.app.get(RemindersService);
    await reminders.scan(at('2030-06-11', '11:00'));
    expect(await mails('ontime@example.test')).toHaveLength(1);
    const board = reminderBoardSchema.parse(
      await ok(f.client.get(`${f.base}/reminders`)),
    ).households;
    expect(board.map((h) => [h.householdId, h.reason])).toEqual([[late.id, 'not_emailed']]);
    expect(board.map((h) => h.householdId)).not.toContain(due.id);
    await settle(f);
  });

  it('does not write again to an address reminded before a merge', async () => {
    const f = await wedding();
    const source = await invited(f, 'Галина', { email: 'merged@example.test' });
    const reminders = t.app.get(RemindersService);
    await reminders.scan(at('2030-06-07', '11:00'));
    const target = await invited(f, 'Дана');
    const preview = await ok(
      f.client.post<{ version: number; sourceVersion: number }>(
        `${f.base}/households/${target.id}/merge/preview`,
        { sourceId: source.id },
      ),
    );
    await ok(
      f.client.post(`${f.base}/households/${target.id}/merge`, {
        sourceId: source.id,
        version: preview.version,
        sourceVersion: preview.sourceVersion,
      }),
    );
    await reminders.scan(at('2030-06-07', '12:00'));
    expect(await mails('merged@example.test')).toHaveLength(1);
    await settle(f);
  });

  it('refuses e-mail reminders and drops the date once the deadline is over', async () => {
    const f = await wedding('2020-05-01');
    const { id } = await invited(f, 'Єва', { email: 'over@example.test' });
    const email = async (purpose: string) =>
      sendEmailResultSchema.parse(
        await ok(f.client.post(`${f.base}/delivery/email`, { householdIds: [id], purpose })),
      );
    expect(await email('reminder')).toEqual({
      queued: 0,
      skipped: [{ householdId: id, reason: 'deadline_passed' }],
    });
    expect((await email('invitation')).queued).toBe(1);
    const [mail] = await t.mailTo('over@example.test');
    expect(mail!.text).not.toContain('2020');
    const board = sendBoardSchema.parse(await ok(f.client.get(`${f.base}/delivery`)));
    expect(board.households[0]!.text).not.toContain('2020');
    await settle(f);
  });
});

describe('unverified accounts', () => {
  it('neither send invitations nor receive or trigger data mails', async () => {
    const f = await wedding();
    await t.db.user.update({ where: { id: f.userId }, data: { emailVerifiedAt: null } });
    const { id } = await invited(f, 'Жанна', { email: 'unverified-guest@example.test' });
    const reply = await f.client.post(`${f.base}/delivery/email`, { householdIds: [id] });
    expect([reply.status, errorCode(reply)]).toEqual([403, 'email_not_verified']);
    await answerAll(f, (await invited(f, 'Зоя')).id, at('2030-06-05', '10:00'));
    await t.app.get(RemindersService).scan(at('2030-06-06', '11:00'));
    await t.app.get(DigestService).scan(at('2030-06-07', '09:00'));
    expect(await mails('unverified-guest@example.test')).toHaveLength(0);
    expect(await optional(f.email)).toHaveLength(0);
    await settle(f);
  });
});

describe('unsubscribe link', () => {
  it('cannot silence an address that replaced the mailed one', async () => {
    const f = await wedding();
    const { id } = await invited(f, 'Інна', { email: 'typo@example.test' });
    await ok(f.client.post(`${f.base}/delivery/email`, { householdIds: [id] }));
    const [mail] = await t.mailTo('typo@example.test');
    const token = /\/public\/unsubscribe\/([^>]+)>/.exec(mail!.headers!['List-Unsubscribe']!)![1]!;
    await t.db.household.update({ where: { id }, data: { email: 'right@example.test' } });
    await ok(t.client({ ip: nextIp() }).post(`/public/unsubscribe/${token}`));
    const household = await t.db.household.findUniqueOrThrow({ where: { id } });
    expect(household.emailOptOutAt).toBeNull();
    await settle(f);
  });
});

describe('digest', () => {
  it('counts the people split off after answering', async () => {
    const f = await wedding();
    const family = await addHousehold(f, {
      name: 'Ткачі',
      guests: [{ firstName: 'Кіра' }, { firstName: 'Лев' }],
    });
    await answerAll(f, family.id, at('2030-04-10', '10:00'));
    const { version } = await t.db.household.findUniqueOrThrow({ where: { id: family.id } });
    await ok(
      f.client.post(`${f.base}/households/${family.id}/split`, {
        version,
        guestIds: [family.guests[1]!.id],
      }),
    );
    await t.app.get(DigestService).scan(at('2030-04-11', '09:00'));
    const [mail] = await optional(f.email);
    expect(mail!.text).toContain('Ткачі: буде 2');
    await settle(f);
  });

  it.each([new Error('down'), new MailOutcomeUnknown()])(
    'retries with the body it first rendered after %s',
    async (failure) => {
      const f = await wedding();
      const { id } = await addHousehold(f, { name: 'Перші', guests: [{ firstName: 'Марк' }] });
      await answerAll(f, id, at('2030-04-20', '10:00'));
      const send = provider.send.bind(provider);
      const tried: MailMessage[] = [];
      vi.spyOn(provider, 'send').mockImplementation((message) => {
        if (message.to !== f.email) return send(message);
        tried.push(message);
        return tried.length === 1 ? Promise.reject(failure) : send(message);
      });
      const digest = t.app.get(DigestService);
      await digest.scan(at('2030-04-21', '09:00'));
      await t.db.household.update({ where: { id }, data: { name: 'Другі' } });
      await digest.scan(at('2030-04-21', '09:15'));
      expect(tried).toHaveLength(2);
      expect(tried[1]).toEqual(tried[0]);
      await settle(f);
    },
  );
});

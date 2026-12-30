import {
  bulkMarkResultSchema,
  deliveryHistorySchema,
  sendBoardSchema,
  sendEmailResultSchema,
  type SendBoardDto,
} from '@wp/core/contracts/delivery';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mailStrings } from '../../src/mail/messages.js';
import { EmailDelivery } from '../../src/modules/delivery/email-delivery.js';
import { readFileMail } from '../../src/providers/mail/file.js';
import { MAIL, MailOutcomeUnknown, type MailProvider } from '../../src/providers/mail/mail.js';
import { addHousehold, couple, linkOf, ok, openLink, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
let other: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'delivery@example.test');
  other = await couple(t, 'delivery-other@example.test');
});
afterAll(() => t.close());

const household = (name: string, extra: object = {}) =>
  addHousehold(f, { guests: [{ firstName: name, lastName: 'Коваль' }], ...extra });

const board = async (query = '', client = f.client) =>
  sendBoardSchema.parse(await ok(client.get<SendBoardDto>(`${f.base}/delivery${query}`)));
const row = async (id: string) => (await board()).households.find((h) => h.householdId === id)!;

const send = async (householdIds: string[], purpose = 'invitation') =>
  sendEmailResultSchema.parse(
    await ok(f.client.post(`${f.base}/delivery/email`, { householdIds, purpose })),
  );

const delivered = async (householdId: string) => {
  await vi.waitFor(async () => {
    const rows = await t.db.deliveryLog.findMany({ where: { householdId, channel: 'email' } });
    expect(rows.map((r) => r.status)).toEqual(['sent']);
  });
};

/** A queued row without a job, as left behind by a lost job. */
const queuedRow = async (householdId: string, createdAt = new Date()) => {
  const id = randomUUID();
  await t.db.deliveryLog.create({
    data: {
      id,
      weddingId: f.weddingId,
      householdId,
      channel: 'email',
      status: 'queued',
      createdAt,
    },
  });
  return id;
};
const statusOf = async (id: string) =>
  (await t.db.deliveryLog.findUniqueOrThrow({ where: { id } })).status;

describe('send board', () => {
  it('offers every channel in the language of the family', async () => {
    const { id } = await household('Анна', { preferredLocale: 'en', phone: '+380671234567' });
    expect((await row(id)).links).toBeNull();
    const url = await linkOf(f, id);
    const got = await row(id);
    expect(got).toMatchObject({ locale: 'en', url, linkStatus: 'active', emailStatus: null });
    expect(got.text).toContain('invite you');
    expect(got.links!.whatsapp.startsWith('https://wa.me/380671234567?text=')).toBe(true);
    expect(got.links!.telegram).toContain(encodeURIComponent(url));
    expect(got.links!.viber).toContain(encodeURIComponent(url));
    expect(got.links!.share).toMatchObject({ url, title: 'Wedding invitation' });

    const reminder = await board('?purpose=reminder');
    expect(reminder.households.find((h) => h.householdId === id)!.text).toContain('reminder');
  });

  it('filters by sent, opened and answered and marks in bulk', async () => {
    const a = await household('Богдан');
    const b = await household('Вікторія');
    const revoked = await household('Галина');
    await linkOf(f, revoked.id);
    await ok(f.client.request('DELETE', `${f.base}/households/${revoked.id}/invite-link`));

    const marked = bulkMarkResultSchema.parse(
      await ok(
        f.client.post(`${f.base}/delivery/mark-sent`, {
          householdIds: [a.id, b.id, revoked.id],
          channel: 'viber',
        }),
      ),
    );
    expect(marked).toEqual({
      marked: 2,
      skipped: [{ householdId: revoked.id, reason: 'revoked' }],
    });
    await (
      await openLink(t, await linkOf(f, a.id))
    ).client.post(`/guest/${f.publicId}/opened`, {
      householdPublicId: (await t.db.household.findUniqueOrThrow({ where: { id: a.id } })).publicId,
    });
    await t.db.household.update({ where: { id: b.id }, data: { respondedAt: new Date() } });

    const ids = async (filter: string) =>
      (await board(`?filter=${filter}`)).households.map((h) => h.householdId);
    expect(await ids('sent')).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await ids('not_sent')).not.toContain(a.id);
    expect(await ids('not_sent')).toContain(revoked.id);
    expect(await ids('opened')).toContain(a.id);
    expect(await ids('answered')).toEqual([b.id]);
    expect((await row(a.id)).lastDelivery).toMatchObject({ channel: 'viber', status: 'marked' });
    const { counts } = await board('?filter=answered');
    expect(counts.answered).toBe(1);
    expect(counts.all).toBeGreaterThan(counts.sent);
  });
});

describe('invitation e-mails', () => {
  it('sends once, with unsubscribe headers, and records the history', async () => {
    const anna = await household('Дарина', { email: 'daryna@example.test', preferredLocale: 'en' });
    const silent = await household('Євген');
    const off = await household('Жанна', { email: 'zhanna@example.test' });
    await t.db.household.update({ where: { id: off.id }, data: { emailOptOutAt: new Date() } });

    const ids = [anna.id, silent.id, off.id];
    const first = await send(ids);
    expect(first.queued).toBe(1);
    expect(first.skipped).toEqual(
      expect.arrayContaining([
        { householdId: silent.id, reason: 'no_email' },
        { householdId: off.id, reason: 'opted_out' },
      ]),
    );
    expect((await send([anna.id])).skipped).toEqual([
      { householdId: anna.id, reason: 'already_queued' },
    ]);
    await delivered(anna.id);

    const mail = await readFileMail(t.mailDir, 'daryna@example.test');
    expect(mail).toHaveLength(1);
    expect(mail[0]!.subject).toContain(': wedding invitation');
    expect(mail[0]!.html).toContain(await linkOf(f, anna.id));
    expect(mail[0]!.text).toContain('/unsubscribe/');
    expect(mail[0]!.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(mail[0]!.headers!['List-Unsubscribe']).toContain('/api/v1/public/unsubscribe/');

    expect((await row(anna.id)).emailStatus).toBe('sent');
    expect((await row(anna.id)).sentAt).not.toBeNull();
    const history = deliveryHistorySchema.parse(
      await ok(f.client.get(`${f.base}/delivery/history?householdId=${anna.id}`)),
    );
    expect(history.entries).toMatchObject([
      { channel: 'email', status: 'sent', byName: 'Test Person', locale: 'en' },
    ]);
  });

  it('uses the words the couple wrote for the link, in the language they wrote them', async () => {
    const site = await ok(f.client.get<{ version: number }>(`${f.base}/site`));
    const own = 'Чекаємо на вас у нашому саду.\nБудемо щасливі бачити!';
    await ok(
      f.client.patch(`${f.base}/site`, {
        version: site.version,
        content: { uk: { shareText: own } },
      }),
    );
    const zoya = await household('Зоя', { email: 'zoya@example.test', preferredLocale: 'uk' });
    const jan = await household('Jan', { preferredLocale: 'en' });
    await linkOf(f, zoya.id);
    await linkOf(f, jan.id);
    expect((await row(zoya.id)).text).toBe(own);
    expect((await row(jan.id)).text).toContain('invite you');
    const reminder = await board('?purpose=reminder');
    expect(reminder.households.find((h) => h.householdId === zoya.id)!.text).not.toBe(own);

    await send([zoya.id]);
    await delivered(zoya.id);
    const [mail] = await readFileMail(t.mailDir, 'zoya@example.test');
    expect(mail!.text).toContain('Чекаємо на вас у нашому саду.');
    expect(mail!.text).toContain('Будемо щасливі бачити!');
    const { source, policy } = mailStrings('uk').guestPrivacy;
    for (const body of [mail!.text, mail!.html]) {
      expect(body).toContain(source);
      expect(body).not.toContain(policy);
    }
  });

  it('pages the history without losing rows written together', async () => {
    const all = deliveryHistorySchema.parse(
      await ok(f.client.get(`${f.base}/delivery/history?limit=200`)),
    );
    const seen: string[] = [];
    let before = '';
    do {
      const page = deliveryHistorySchema.parse(
        await ok(f.client.get(`${f.base}/delivery/history?limit=1${before}`)),
      );
      seen.push(...page.entries.map((e) => e.id));
      before = page.nextBefore ? `&before=${page.nextBefore}` : '';
    } while (before);
    expect(seen).toEqual(all.entries.map((e) => e.id));
  });

  it('does not duplicate after a crash between sending and marking', async () => {
    const { id } = await household('Зіна', { email: 'zina@example.test' });
    await linkOf(f, id);
    const provider = t.app.get<MailProvider>(MAIL);
    const spy = vi.spyOn(provider, 'send');
    const delivery = t.app.get(EmailDelivery);
    const logId = await queuedRow(id);

    const crash = vi.spyOn(t.db, '$transaction').mockRejectedValueOnce(new Error('died'));
    await expect(delivery.deliver(logId, { attempt: 1 })).rejects.toThrow('died');
    crash.mockRestore();
    expect(await statusOf(logId)).toBe('queued');
    await delivery.deliver(logId, { attempt: 2 });
    expect(await statusOf(logId)).toBe('sent');
    expect(spy).toHaveBeenCalledTimes(1);

    // Died before the send was recorded at all: the provider gets the same key again.
    await t.db.notificationLog.update({
      where: { key: `delivery:${logId}` },
      data: { status: 'pending', leaseUntil: new Date(0) },
    });
    await t.db.deliveryLog.update({ where: { id: logId }, data: { status: 'queued' } });
    await delivery.deliver(logId, { attempt: 3 });
    expect(spy.mock.calls.map(([m]) => m.idempotencyKey)).toEqual([
      `delivery:${logId}`,
      `delivery:${logId}`,
    ]);
    spy.mockRestore();
  });

  it('fails unknown outcomes immediately and expires stale jobs before dispatch', async () => {
    const { id } = await household('Алла', { email: 'unknown@example.test' });
    await linkOf(f, id);
    const delivery = t.app.get(EmailDelivery);
    const send = vi
      .spyOn(t.app.get<MailProvider>(MAIL), 'send')
      .mockRejectedValue(new MailOutcomeUnknown());
    try {
      const unknown = await queuedRow(id);
      const stale = await queuedRow(id, new Date(Date.now() - 86_400_000));
      for (const [logId, errorCode] of [
        [unknown, 'send_failed'],
        [stale, 'expired'],
      ] as const) {
        await delivery.deliver(logId, { attempt: 1 });
        await delivery.deliver(logId, { attempt: 2 });
        expect(await t.db.deliveryLog.findUnique({ where: { id: logId } })).toMatchObject({
          status: 'failed',
          errorCode,
        });
      }
      expect(send).toHaveBeenCalledTimes(1);
      expect((await t.db.household.findUniqueOrThrow({ where: { id } })).sentAt).toBeNull();
    } finally {
      send.mockRestore();
    }
  });

  it('records a refusal after the last attempt and recovers lost jobs', async () => {
    const { id } = await household('Ірма', { email: 'bounce@example.test' });
    const provider = t.app.get<MailProvider>(MAIL);
    const delivery = t.app.get(EmailDelivery);
    await linkOf(f, id);
    const refused = vi.spyOn(provider, 'send').mockRejectedValue(new Error('refused'));
    const logId = await queuedRow(id);
    await expect(delivery.deliver(logId, { attempt: 1 })).rejects.toThrow('refused');
    expect(await statusOf(logId)).toBe('queued');
    await expect(delivery.deliver(logId, { attempt: 5 })).rejects.toThrow('refused');
    expect(await statusOf(logId)).toBe('failed');
    refused.mockRestore();

    const stale = await queuedRow(id, new Date(Date.now() - 2 * 86_400_000));
    const lost = await queuedRow(id, new Date(Date.now() - 3_600_000));
    await delivery.recover(new Date());
    expect(await statusOf(stale)).toBe('failed');
    await vi.waitFor(async () => expect(await statusOf(lost)).toBe('sent'));
  });

  it('drops a queued mail whose recipient unsubscribed or whose link was withdrawn', async () => {
    const { id } = await household('Кіра', { email: 'kira@example.test' });
    await linkOf(f, id);
    await ok(f.client.request('DELETE', `${f.base}/households/${id}/invite-link`));
    const logId = await queuedRow(id);
    await t.app.get(EmailDelivery).deliver(logId, { attempt: 1 });
    expect(await statusOf(logId)).toBe('failed');
    expect(await readFileMail(t.mailDir, 'kira@example.test')).toHaveLength(0);
    expect((await send([id])).skipped).toEqual([{ householdId: id, reason: 'revoked' }]);
  });
});

describe('access', () => {
  it('shows links and contacts, and mails, only with guests access', async () => {
    const { id } = await household('Лада', { email: 'lada@example.test', phone: '+48500100200' });
    await linkOf(f, id);
    const helper = t.client();
    const userId = await helper.register('delivery-helper@example.test');
    const member = await t.db.weddingMember.create({
      data: { weddingId: f.weddingId, userId, role: 'helper', sections: ['invitation'] },
    });
    const seen = await board('', helper);
    expect(seen.households.find((h) => h.householdId === id)).toMatchObject({
      url: null,
      links: null,
      text: null,
      email: null,
      phoneE164: null,
    });
    expect(JSON.stringify(seen)).not.toContain('/i/');
    const body = { householdIds: [id] };
    const mail = await helper.post(`${f.base}/delivery/email`, body);
    expect([mail.status, errorCode(mail)]).toEqual([403, 'forbidden']);

    await t.db.weddingMember.update({ where: { id: member.id }, data: { sections: ['guests'] } });
    expect((await helper.get(`${f.base}/delivery`)).status).toBe(403);
  });

  it('keeps weddings apart', async () => {
    const { id } = await household('Марія', { email: 'maria@example.test' });
    expect((await other.client.get(`${f.base}/delivery`)).status).toBe(404);
    const body = { householdIds: [id], channel: 'copy' };
    expect((await other.client.post(`${other.base}/delivery/mark-sent`, body)).status).toBe(404);
    expect((await other.client.post(`${other.base}/delivery/email`, body)).status).toBe(404);
    expect(await t.db.deliveryLog.count({ where: { householdId: id } })).toBe(0);
  });
});

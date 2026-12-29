import { notificationPreferencesSchema, unsubscribeSchema } from '@wp/core/contracts/notifications';
import { resolveLocal, toDbDate } from '@wp/core/time';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DigestService } from '../../src/modules/notifications/digest.service.js';
import { PaymentNoticeService } from '../../src/modules/notifications/payments.service.js';
import { MAIL, MailOutcomeUnknown, type MailProvider } from '../../src/providers/mail/mail.js';
import { readFileMail, type StoredMail } from '../../src/providers/mail/file.js';
import {
  addHousehold,
  couple,
  linkOf,
  nextIp,
  ok,
  openLink,
  verifyEmail,
  type Fixture,
} from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

const ZONE = 'Europe/Kyiv';
const at = (date: string, time: string) => resolveLocal(date, time, ZONE);

let t: TestApp;
let digest: DigestService;
let payments: PaymentNoticeService;
let serial = 0;
beforeAll(async () => {
  t = await startTestApp();
  digest = t.app.get(DigestService);
  payments = t.app.get(PaymentNoticeService);
});
afterAll(() => t.close());

async function wedding() {
  serial += 1;
  const email = `owner${serial}@example.test`;
  return { ...(await couple(t, email)), email };
}

/** Without the account mails sent at registration. */
const mails = async (address: string) =>
  (await readFileMail(t.mailDir, address)).filter((m) => m.headers?.['List-Unsubscribe']);

async function household(f: Fixture, name: string, extra: object = {}) {
  return addHousehold(f, { guests: [{ firstName: name, lastName: 'Ткач' }], ...extra });
}

/** A guest answers through the link; the revision is then dated to the wished time. */
async function answer(f: Fixture, householdId: string, when: Date, extra: object = {}) {
  const guest = await openLink(t, await linkOf(f, householdId));
  const view = await guest.view();
  await ok(
    guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
      householdPublicId: view.householdPublicId,
      householdVersion: view.householdVersion,
      idempotencyKey: `answer-${nextIp()}`,
      locale: 'uk',
      guests: [
        {
          guestId: view.guests[0]!.id,
          responses: [{ eventId: f.events.ceremony, status: 'attending' }],
          ...extra,
        },
      ],
    }),
  );
  await t.db.responseRevision.updateMany({
    // Only what was just written: the test dates are years ahead of the clock.
    where: { householdId, createdAt: { lt: new Date('2029-01-01') } },
    data: { createdAt: when },
  });
}

/** Revisions of earlier cases would otherwise be reported again. */
const forget = () => t.db.responseRevision.deleteMany();

describe('answer digest', () => {
  it('is quiet without news and reports once, without dietary content', async () => {
    const f = await wedding();
    const { id } = await household(f, 'Анна');
    await digest.scan(at('2030-03-30', '10:00'));
    expect(await mails(f.email)).toHaveLength(0);

    await answer(f, id, at('2030-03-30', '12:00'), {
      dietary: { text: 'горіхи-секрет', consent: true },
    });
    await digest.scan(at('2030-03-30', '20:00'));
    expect(await mails(f.email)).toHaveLength(0);
    // The clocks move on 31 March: nine o'clock local is 06:00 UTC that day.
    await digest.scan(at('2030-03-31', '08:59'));
    expect(await mails(f.email)).toHaveLength(0);
    await digest.scan(at('2030-03-31', '09:00'));
    await digest.scan(at('2030-03-31', '09:15'));
    await digest.scan(at('2030-04-01', '09:00'));
    const sent = await mails(f.email);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('Анна');
    expect(sent[0]!.text).toContain(`/app/w/${f.weddingId}/overview`);
    expect(JSON.stringify(sent[0])).not.toContain('горіхи');
    expect(sent[0]!.headers!['List-Unsubscribe']).toContain('/public/unsubscribe/');
    const member = await t.db.weddingMember.findFirstOrThrow({
      where: { weddingId: f.weddingId },
    });
    expect(member.lastDigestAt).toEqual(at('2030-03-31', '09:00'));
    await forget();
  });

  it('follows the chosen frequency and writes to the studio owner too', async () => {
    const f = await wedding();
    const { id } = await household(f, 'Борис');
    const prefs = notificationPreferencesSchema.parse(
      await ok(
        f.client.request('PUT', '/notifications/preferences', { digestFrequency: 'few_hours' }),
      ),
    );
    expect(prefs).toMatchObject({ digestFrequency: 'few_hours', digest: true, all: true });

    const owner = t.client({ ip: nextIp() });
    const ownerId = await owner.register('studio-owner@example.test');
    await verifyEmail(t, ownerId);
    const studio = await t.db.studio.create({
      data: { name: 'Studio', members: { create: { userId: ownerId, role: 'owner' } } },
    });
    await t.db.weddingStudioLink.create({
      data: { weddingId: f.weddingId, studioId: studio.id },
    });

    await answer(f, id, at('2030-04-10', '10:00'));
    await digest.scan(at('2030-04-10', '13:05'));
    expect(await mails(f.email)).toHaveLength(1);
    // Once a day for the owner, who did not change anything.
    expect(await mails('studio-owner@example.test')).toHaveLength(0);
    await digest.scan(at('2030-04-11', '09:05'));
    expect(await mails('studio-owner@example.test')).toHaveLength(1);
    expect(await mails(f.email)).toHaveLength(1);

    // An unlinked studio hears nothing more.
    await t.db.weddingStudioLink.updateMany({
      where: { weddingId: f.weddingId },
      data: { unlinkedAt: new Date() },
    });
    await answer(f, id, at('2030-04-11', '10:00'), { needsTransfer: true });
    await digest.scan(at('2030-04-12', '09:05'));
    expect(await mails('studio-owner@example.test')).toHaveLength(1);
    expect(await mails(f.email)).toHaveLength(2);
    await forget();
  });

  it('stays silent for a dietary change alone and for a muted recipient', async () => {
    const f = await wedding();
    const { id } = await household(f, 'Віра');
    await answer(f, id, at('2030-05-01', '10:00'));
    await digest.scan(at('2030-05-02', '09:00'));
    await answer(f, id, at('2030-05-02', '10:00'), {
      dietary: { text: 'лактоза', consent: true },
    });
    await digest.scan(at('2030-05-03', '09:00'));
    expect(await mails(f.email)).toHaveLength(1);

    await ok(f.client.request('PUT', '/notifications/preferences', { digest: false }));
    await answer(f, id, at('2030-05-03', '10:00'), { needsTransfer: true });
    await digest.scan(at('2030-05-04', '09:00'));
    expect(await mails(f.email)).toHaveLength(1);
    await forget();
  });
});

describe('vendor payment notices', () => {
  async function payment(f: Fixture, due: string, created: Date, extra: object = {}) {
    const vendor = await t.db.vendor.create({
      data: { weddingId: f.weddingId, name: 'Флорист' },
    });
    return t.db.vendorPayment.create({
      data: {
        weddingId: f.weddingId,
        vendorId: vendor.id,
        amountMinor: 1_250_000,
        dueDate: toDbDate(due),
        createdAt: created,
        ...extra,
      },
    });
  }
  const count = async (address: string) => (await mails(address)).length;

  it('writes three days before and on the day, at 10:00 wedding time', async () => {
    const f = await wedding();
    await payment(f, '2030-03-31', new Date('2030-01-10T12:00:00Z'));
    await payments.scan(at('2030-03-27', '12:00'));
    await payments.scan(at('2030-03-28', '09:59'));
    expect(await count(f.email)).toBe(0);
    await payments.scan(at('2030-03-28', '10:00'));
    await payments.scan(at('2030-03-29', '10:00'));
    expect(await count(f.email)).toBe(1);
    await payments.scan(at('2030-03-31', '09:59'));
    expect(await count(f.email)).toBe(1);
    await payments.scan(at('2030-03-31', '10:00'));
    await payments.scan(at('2030-03-31', '15:00'));
    await payments.scan(at('2030-04-01', '10:00'));
    const sent: StoredMail[] = await mails(f.email);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.text).toContain('Флорист');
    expect(sent[0]!.text).toContain(`/app/w/${f.weddingId}/budget`);
    expect(sent[0]!.subject).not.toBe(sent[1]!.subject);
  });

  it('retains the same unconfirmed payment notice across scans', async () => {
    const f = await wedding();
    const paymentRow = await payment(f, '2030-06-15', new Date('2030-01-10T12:00:00Z'));
    const spy = vi
      .spyOn(t.app.get<MailProvider>(MAIL), 'send')
      .mockRejectedValue(new MailOutcomeUnknown());
    try {
      await payments.scan(at('2030-06-12', '10:00'));
      await payments.scan(at('2030-06-13', '10:00'));
      const keys = spy.mock.calls.map(([m]) => m.idempotencyKey);
      expect(keys).toHaveLength(2);
      expect(keys[0]).toContain('payment:' + paymentRow.id + ':');
      expect(keys[1]).toBe(keys[0]);
      expect(await t.db.notificationLog.findUnique({ where: { key: keys[0] } })).toMatchObject({
        status: 'pending',
        attempts: 2,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('skips paid, cancelled and late-entered payments, and respects the switch', async () => {
    const f = await wedding();
    const early = new Date('2030-01-10T12:00:00Z');
    await payment(f, '2030-07-10', early, { status: 'paid', paidOn: toDbDate('2030-07-01') });
    await payment(f, '2030-07-10', early, { status: 'cancelled' });
    await payment(f, '2030-07-09', at('2030-07-09', '11:00'));
    await payments.scan(at('2030-07-09', '12:00'));
    await payments.scan(at('2030-07-10', '12:00'));
    expect(await count(f.email)).toBe(0);

    await payment(f, '2030-08-10', early);
    await ok(f.client.request('PUT', '/notifications/preferences', { payments: false }));
    await payments.scan(at('2030-08-10', '12:00'));
    expect(await count(f.email)).toBe(0);
  });
});

describe('unsubscribe', () => {
  const tokenFrom = (mail: StoredMail) =>
    /\/public\/unsubscribe\/([^>]+)>/.exec(mail.headers!['List-Unsubscribe']!)![1]!;

  /** What a mail provider does: no Origin, no cookies, a form body. */
  const oneClick = (token: string) =>
    fetch(`${t.url}/api/v1/public/unsubscribe/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });

  async function invitationTo(f: Fixture, address: string) {
    const { id } = await household(f, 'Гліб', { email: address });
    await ok(f.client.post(`${f.base}/delivery/email`, { householdIds: [id] }));
    await t.mailTo(address);
    const [mail] = await mails(address);
    return { id, token: tokenFrom(mail!) };
  }

  it('stops a household in one click without login, also after a merge', async () => {
    const f = await wedding();
    const { id, token } = await invitationTo(f, 'stop@example.test');
    const twin = await household(f, 'Дана', { email: 'stop@example.test' });
    const visitor = t.client({ ip: nextIp(), origin: null });
    const path = `/public/unsubscribe/${token}`;

    expect(unsubscribeSchema.parse(await ok(visitor.get(path)))).toEqual({
      kind: 'household',
      category: null,
      locale: 'uk',
      unsubscribed: false,
    });
    expect((await oneClick(token)).status).toBe(200);
    expect((await oneClick(token)).status).toBe(200);
    const optedOut = async (householdId: string) =>
      Boolean(
        (await t.db.household.findUniqueOrThrow({ where: { id: householdId } })).emailOptOutAt,
      );
    expect([await optedOut(id), await optedOut(twin.id)]).toEqual([true, true]);

    // Coming back is a deliberate act from the page, so the origin is checked.
    expect((await visitor.post(`${path}/resubscribe`)).status).toBe(403);
    await ok(t.client({ ip: nextIp() }).post(`${path}/resubscribe`));
    expect(await optedOut(id)).toBe(false);

    const target = await household(f, 'Єгор');
    const preview = await ok(
      f.client.post<{ version: number; sourceVersion: number }>(
        `${f.base}/households/${target.id}/merge/preview`,
        { sourceId: id },
      ),
    );
    await ok(
      f.client.post(`${f.base}/households/${target.id}/merge`, {
        sourceId: id,
        version: preview.version,
        sourceVersion: preview.sourceVersion,
      }),
    );
    expect((await oneClick(token)).status).toBe(200);
    expect(await optedOut(target.id)).toBe(true);

    const redirect = await fetch(`${t.url}/api/v1${path}`, {
      headers: { accept: 'text/html,application/xhtml+xml' },
      redirect: 'manual',
    });
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get('location')).toBe(`${t.config.webOrigin}/unsubscribe/${token}`);
  });

  it('mutes one category of a user from the digest link', async () => {
    const f = await wedding();
    const { id } = await household(f, 'Жанна');
    await answer(f, id, at('2030-06-01', '10:00'));
    await digest.scan(at('2030-06-02', '09:00'));
    const token = tokenFrom((await mails(f.email))[0]!);
    const visitor = t.client({ ip: nextIp() });
    expect(await ok(visitor.get(`/public/unsubscribe/${token}`))).toMatchObject({
      kind: 'user',
      category: 'digest',
      unsubscribed: false,
    });
    expect((await oneClick(token)).status).toBe(200);
    const prefs = await ok(f.client.get('/notifications/preferences'));
    expect(prefs).toMatchObject({ all: true, digest: false, deadline: true, payments: true });
    await forget();
  });

  it('refuses a forged or altered token', async () => {
    const f = await wedding();
    const { id, token } = await invitationTo(f, 'forged@example.test');
    const visitor = t.client({ ip: nextIp() });
    const other = await household(f, 'Інна');
    for (const bad of [token.replace(id, other.id), `${token.slice(0, -2)}xx`, 'h_nobody.1.sig']) {
      const reply = await visitor.post(`/public/unsubscribe/${bad}`);
      expect(errorCode(reply), bad).toBe('token_invalid');
    }
    expect(
      (await t.db.household.findUniqueOrThrow({ where: { id: other.id } })).emailOptOutAt,
    ).toBeNull();
    expect((await visitor.get('/notifications/preferences')).status).toBe(401);
  });
});

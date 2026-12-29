/** Retention acts on the wedding date as it is when it acts, and says so only when delivered. */
import type { WeddingPrivacyDto } from '@wp/core/contracts/privacy';
import { retentionDates } from '@wp/core/entitlements';
import { addDays, addMonths, type LocalDate, toDbDate, todayIn } from '@wp/core/time';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NotificationLease } from '../../src/infra/notification-lease.js';
import { REPORTER } from '../../src/infra/tokens.js';
import { lockWedding } from '../../src/infra/transaction.js';
import { formatDate, PrivacyMail } from '../../src/modules/privacy/privacy-mail.js';
import { Retention } from '../../src/modules/privacy/retention.js';
import { MailOutcomeUnknown } from '../../src/providers/mail/mail.js';
import type { ErrorReporter } from '../../src/providers/sentry.js';
import { addHousehold, couple, ok, type Fixture } from './fixtures.js';
import { startTestApp, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

let serial = 0;
// Purge keeps what was written after its moment, and the settings refuse an archived date: every
// run is therefore set after the real present, from today's weddings.
const today = todayIn('UTC', new Date());
/** Noon in the wedding's timezone (UTC here), so every run lands on the day it names. */
const noon = (day: LocalDate) => new Date(`${day}T12:00:00.000Z`);
const run = (now: Date) => t.app.get(Retention).run(now);

/** A couple with one household whose contacts retention removes. */
async function wedding(date: LocalDate) {
  serial += 1;
  const f = await couple(t, `pretention${serial}@example.test`);
  const { id } = await addHousehold(f, {
    name: 'Шевчук Марія',
    phone: '+380671234567',
    email: 'family@example.test',
    guests: [{ firstName: 'Марія' }],
    events: [f.events.ceremony],
  });
  await t.db.wedding.update({
    where: { id: f.weddingId },
    data: { date: toDbDate(date), timezone: 'UTC' },
  });
  const read = () => t.db.wedding.findUniqueOrThrow({ where: { id: f.weddingId } });
  const phone = async () => (await t.db.household.findUniqueOrThrow({ where: { id } })).phoneE164;
  const requests = () =>
    t.db.deletionRequest.count({ where: { kind: 'retention', weddingId: f.weddingId } });
  return { f, read, phone, requests, ...retentionDates(date) };
}

/** The notices written for one wedding, with the date each one promised. */
function letters(f: Fixture) {
  const mail = t.app.get(PrivacyMail);
  const spy = vi.spyOn(mail, 'sendNow');
  onTestFinished(() => spy.mockRestore());
  return () =>
    spy.mock.calls
      .filter(([, letter, path]) => letter === 'retentionNotice' && path.includes(f.weddingId))
      .map(([, , , values]) => values('en').date);
}

const moveTo = (f: Fixture, date: LocalDate) => ok(f.client.patch(`${f.base}/date`, { date }));

/** Waits until a statement of this database waits for a row lock, at most five seconds. */
async function lockWaited(): Promise<void> {
  const until = Date.now() + 5_000;
  for (;;) {
    const [row] = await t.db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n > 0) return;
    if (Date.now() > until) throw new Error('Retention never waited for the wedding lock');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 20);
      onTestFinished(() => clearTimeout(timer));
    });
  }
}

/** Moves the date in a transaction that holds the wedding lock until retention waits for it. */
async function moveWhileLocked(weddingId: string, date: LocalDate, now: Date): Promise<void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const lockTaken = new Promise<void>((resolve) => (locked = resolve));
  const move = t.db.$transaction(
    async (tx) => {
      await lockWedding(tx, weddingId);
      await tx.wedding.update({ where: { id: weddingId }, data: { date: toDbDate(date) } });
      locked();
      await held;
    },
    { timeout: 20_000 },
  );
  await lockTaken;
  const job = run(now);
  try {
    await lockWaited();
  } finally {
    release();
    await move;
  }
  await job;
}

describe('a date moved while the job runs', () => {
  it('keeps the data when the move commits while purge waits for the lock', async () => {
    const w = await wedding(today);
    const now = noon(w.purgeOn);
    await t.db.wedding.update({
      where: { id: w.f.weddingId },
      data: { retentionNoticeAt: noon(w.noticeOn), retentionNoticeTriedAt: noon(w.noticeOn) },
    });
    await moveWhileLocked(w.f.weddingId, addMonths(w.purgeOn, 1), now);
    expect(await w.phone()).not.toBeNull();
    expect((await w.read()).purgedAt).toBeNull();
    expect(await w.requests()).toBe(0);
  });

  it('sends no notice for a date moved while the notice step waits', async () => {
    const w = await wedding(addDays(today, 1));
    const sent = letters(w.f);
    await moveWhileLocked(w.f.weddingId, addMonths(w.purgeOn, 1), noon(w.noticeOn));
    expect(sent()).toEqual([]);
    expect((await w.read()).retentionNoticeAt).toBeNull();
  });

  it('records no notice for the new date when the move lands during sending', async () => {
    const w = await wedding(addDays(today, 2));
    const mail = t.app.get(PrivacyMail);
    const original = mail.sendNow.bind(mail);
    const send = vi.spyOn(mail, 'sendNow').mockImplementation(async (...args) => {
      await t.db.wedding.update({
        where: { id: w.f.weddingId },
        data: { date: toDbDate(addMonths(w.purgeOn, 1)) },
      });
      return original(...args);
    });
    onTestFinished(() => send.mockRestore());
    await run(noon(w.noticeOn));
    expect((await w.read()).retentionNoticeAt).toBeNull();
  });
});

describe('a date moved through the settings', () => {
  it('moved later after the notice: keeps the data and notices again for the new date', async () => {
    const w = await wedding(today);
    const sent = letters(w.f);
    await run(noon(w.noticeOn));
    expect((await w.read()).retentionNoticeAt).not.toBeNull();
    const moved = addMonths(today, 1);
    const next = retentionDates(moved);
    await moveTo(w.f, moved);

    await run(noon(w.purgeOn));
    await run(noon(addDays(next.noticeOn, -1)));
    expect(await w.phone()).not.toBeNull();
    expect(sent()).toHaveLength(1);
    await run(noon(next.noticeOn));
    expect(sent()).toHaveLength(2);
    expect(new Set(sent()).size).toBe(2);
    await run(noon(addDays(next.purgeOn, -1)));
    expect(await w.phone()).not.toBeNull();
    await run(noon(next.purgeOn));
    expect(await w.phone()).toBeNull();
    expect(await w.requests()).toBe(1);
  });

  it('moved earlier: the notice comes first, the data stays until the promised date', async () => {
    const w = await wedding(addDays(today, 60));
    const sent = letters(w.f);
    const moved = addDays(today, -25);
    // The new date's clean-up day is already behind; the couple still gets their two weeks.
    const day = addDays(retentionDates(moved).purgeOn, 3);
    await run(noon(day));
    expect(sent()).toEqual([]);
    await moveTo(w.f, moved);
    await run(noon(day));
    expect(sent()).toHaveLength(1);
    expect((await w.read()).retentionNoticeAt).not.toBeNull();
    await run(noon(addDays(day, 13)));
    expect(await w.phone()).not.toBeNull();
    await run(noon(addDays(day, 14)));
    expect(await w.phone()).toBeNull();
    expect(await w.requests()).toBe(1);
  });
});

describe('a date moved in the database', () => {
  // The settings refuse this move (the wedding is archived by then); the job must still keep
  // the promise the letter made.
  it('moved earlier after the notice: keeps the data until the day the letter named', async () => {
    const w = await wedding(addDays(today, 8));
    const sent = letters(w.f);
    await run(noon(w.noticeOn));
    expect(sent()).toEqual([formatDate(w.purgeOn, 'en')]);
    const moved = addDays(today, -2);
    expect(retentionDates(moved).purgeOn < w.purgeOn).toBe(true);
    await t.db.wedding.update({
      where: { id: w.f.weddingId },
      data: { date: toDbDate(moved) },
    });

    await run(noon(addDays(w.purgeOn, -1)));
    expect(await w.phone()).not.toBeNull();
    expect((await w.read()).purgedAt).toBeNull();
    expect(await w.requests()).toBe(0);
    expect(sent()).toHaveLength(1);
    await run(noon(w.purgeOn));
    expect(await w.phone()).toBeNull();
    expect(await w.requests()).toBe(1);
  });
});

describe('two retention runs at once', () => {
  it('erase once, with one deletion request', async () => {
    const w = await wedding(addDays(today, 9));
    await run(noon(w.noticeOn));
    expect((await w.read()).retentionNoticeAt).not.toBeNull();
    await Promise.all([run(noon(w.purgeOn)), run(noon(w.purgeOn))]);
    expect(await w.phone()).toBeNull();
    expect((await w.read()).purgedAt).not.toBeNull();
    expect(await w.requests()).toBe(1);
  });
});

describe('recording the notice', () => {
  it('keeps uncertain notices pending with one alert per day and the original purge clock', async () => {
    const w = await wedding(addDays(today, 10));
    const mail = t.app.get(PrivacyMail);
    const original = mail.sendNow.bind(mail);
    const keys: string[] = [];
    const send = vi.spyOn(mail, 'sendNow').mockImplementation(async (...args) => {
      if (!args[2].includes(w.f.weddingId)) return original(...args);
      keys.push(args[4]);
      throw new MailOutcomeUnknown();
    });
    onTestFinished(() => send.mockRestore());
    for (let i = 0; i < 6; i++) await run(noon(w.noticeOn));
    expect(keys).toHaveLength(6);
    expect(new Set(keys).size).toBe(1);
    expect(await w.read()).toMatchObject({
      retentionNoticeAt: null,
      retentionNoticeTriedAt: noon(w.noticeOn),
    });
    expect(
      await t.db.notificationLog.count({
        where: { weddingId: w.f.weddingId, kind: 'retention_alert' },
      }),
    ).toBe(1);
    await run(noon(w.purgeOn));
    expect(await w.phone()).toBeNull();
    expect((await w.read()).retentionNoticeAt).toBeNull();
  });

  it('waits while another worker holds the letter, and records it once sent', async () => {
    const w = await wedding(addDays(today, 3));
    const lease = t.app.get(NotificationLease);
    const original = lease.runOnce.bind(lease);
    const keys: string[] = [];
    const held = vi.spyOn(lease, 'runOnce').mockImplementation(async (ref, send, seconds) => {
      if (ref.key.startsWith(`retention-notice:${w.f.weddingId}:`) && !keys.includes(ref.key)) {
        keys.push(ref.key);
        await t.db.notificationLog.create({
          data: {
            key: ref.key,
            kind: ref.kind,
            status: 'pending',
            leaseUntil: new Date(Date.now() + 600_000),
            weddingId: w.f.weddingId,
          },
        });
      }
      return original(ref, send, seconds);
    });
    onTestFinished(() => held.mockRestore());
    await run(noon(w.noticeOn));
    expect(keys).toHaveLength(1);
    expect((await w.read()).retentionNoticeAt).toBeNull();
    await t.db.notificationLog.updateMany({
      where: { key: { in: keys } },
      data: { status: 'sent', sentAt: new Date() },
    });
    await run(noon(addDays(w.noticeOn, 1)));
    expect((await w.read()).retentionNoticeAt).not.toBeNull();
  });

  it('records no notice when the wedding has nobody to write to, and erases 14 days after the first attempt', async () => {
    const w = await wedding(addDays(today, 4));
    await t.db.weddingMember.deleteMany({ where: { weddingId: w.f.weddingId } });
    const alerts = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
    onTestFinished(() => alerts.mockRestore());
    const removedUnnoticed = () =>
      alerts.mock.calls.filter(([e]) =>
        (e as Error).message.includes(`Data removed without a delivered notice: ${w.f.weddingId}`),
      ).length;
    // A late first attempt, so its two weeks end after the date's own clean-up day.
    const first = addDays(w.purgeOn, 2);
    await run(noon(first));
    const after = await w.read();
    expect(after.retentionNoticeAt).toBeNull();
    expect(after.retentionNoticeTriedAt).not.toBeNull();

    await run(noon(addDays(first, 13)));
    expect(await w.phone()).not.toBeNull();
    expect(removedUnnoticed()).toBe(0);
    expect((await w.read()).retentionNoticeTriedAt).toEqual(after.retentionNoticeTriedAt);
    await run(noon(addDays(first, 14)));
    expect(await w.phone()).toBeNull();
    expect((await w.read()).retentionNoticeAt).toBeNull();
    expect(await w.requests()).toBe(1);
    expect(removedUnnoticed()).toBe(1);
  });

  it('still notices and cleans an unmoved wedding on time', async () => {
    const w = await wedding(addDays(today, 5));
    const sent = letters(w.f);
    await run(noon(addDays(w.noticeOn, -1)));
    expect(sent()).toEqual([]);
    await run(noon(w.noticeOn));
    expect(sent()).toHaveLength(1);
    expect((await w.read()).retentionNoticeAt).not.toBeNull();
    await run(noon(addDays(w.purgeOn, -1)));
    expect(await w.phone()).not.toBeNull();
    await run(noon(w.purgeOn));
    expect(await w.phone()).toBeNull();
    expect((await w.read()).purgedAt).not.toBeNull();
    expect(await w.requests()).toBe(1);
  });
});

describe('the privacy screen', () => {
  const screen = async (f: Fixture) =>
    (await ok(f.client.get<WeddingPrivacyDto>(`${f.base}/privacy`))).retention;

  it('no longer shows the notice of a date that was moved', async () => {
    const w = await wedding(addDays(today, 6));
    await run(noon(w.noticeOn));
    expect(await screen(w.f)).toEqual({
      date: w.purgeOn,
      noticeSentAt: noon(w.noticeOn).toISOString(),
      purgedAt: null,
    });
    const moved = addMonths(addDays(today, 6), 1);
    await moveTo(w.f, moved);
    expect(await screen(w.f)).toEqual({
      date: retentionDates(moved).purgeOn,
      noticeSentAt: null,
      purgedAt: null,
    });
  });

  it('shows the date the letter named after a late notice', async () => {
    const w = await wedding(addDays(today, 7));
    const sent = letters(w.f);
    const day = addDays(w.purgeOn, 5);
    const named = addDays(day, 14);
    await run(noon(day));
    expect(sent()).toEqual([formatDate(named, 'en')]);
    expect(await screen(w.f)).toEqual({
      date: named,
      noticeSentAt: noon(day).toISOString(),
      purgedAt: null,
    });
  });
});

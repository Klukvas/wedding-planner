import { Queue } from 'bullmq';
import { Writable } from 'node:stream';
import { Controller, Post } from '@nestjs/common';
import { SERVER_RENDER_HEADER } from '@wp/core/http';
import { Prisma } from '@wp/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WeddingAccess } from '../../src/access/decorators.js';
import { createLogger } from '../../src/common/logger.js';
import { scrubEvent } from '../../src/providers/sentry.js';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { NotificationLease } from '../../src/infra/notification-lease.js';
import { Plans } from '../../src/infra/plans.js';
import { Queues } from '../../src/infra/queues.js';
import { MAIL, type MailMessage, type MailProvider } from '../../src/providers/mail/mail.js';
import { Mailer } from '../../src/mail/mailer.js';
import { StudiosService } from '../../src/modules/studios/studios.service.js';
import { errorCode, startTestApp, weddingInput, type TestApp } from './harness.js';

@Controller('probe/weddings/:weddingId')
class ProbeController {
  @WeddingAccess('settings', 'write')
  @Post('settings')
  settings() {
    return {};
  }

  @WeddingAccess('settings', 'reschedule')
  @Post('date')
  date() {
    return {};
  }
}

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp({ controllers: [ProbeController] });
});
afterAll(() => t.close());

const DAY = 86_400_000;
let serial = 0;

async function account() {
  const client = t.client();
  const userId = await client.register(`h${(serial += 1)}@example.test`);
  return { client, userId };
}

async function studio() {
  const owner = await account();
  const { body } = await owner.client.post<{ id: string }>('/studios', {
    name: 'Studio',
    isVenue: false,
  });
  return { ...owner, studioId: body.id };
}

const subscribe = (studioId: string, status: 'active' | 'canceled' | 'paused' = 'active') =>
  t.db.studioSubscription.create({
    data: {
      studioId,
      planKey: 'studio_start',
      interval: 'month',
      currency: 'USD',
      status,
      provider: 'fake',
      providerSubscriptionId: `sub_${studioId}`,
      currentPeriodEnd: new Date(Date.now() + 30 * DAY),
    },
  });

function wedding(data: Partial<Prisma.WeddingUncheckedCreateInput> = {}) {
  const id = `w${(serial += 1)}`;
  return t.db.wedding.create({
    data: {
      ...weddingInput,
      currency: 'UAH',
      locales: ['uk'],
      defaultLocale: 'uk',
      date: new Date(weddingInput.date),
      publicId: `${id}-public`,
      finderSlug: `${id}-finder`,
      ...data,
    },
  });
}

describe('database errors in logs and reports', () => {
  it('carry neither the failing row nor its values', async () => {
    const { id: weddingId } = await wedding();
    const household = await t.db.household.create({
      data: { weddingId, publicId: 'diet-household', name: 'Family' },
    });
    const guest = await t.db.guest.create({
      data: { weddingId, householdId: household.id, firstName: 'G' },
    });
    // Text without consent violates a check constraint, and Postgres quotes the whole row.
    const failures = [
      await t.db.dietaryNote
        .create({ data: { weddingId, guestId: guest.id, text: 'PEANUTSECRET' } })
        .catch((error: unknown) => error),
      await t.db.$executeRaw`
        INSERT INTO "DietaryNote" ("id", "weddingId", "guestId", "text", "updatedAt")
        VALUES ('n1', ${weddingId}, ${guest.id}, 'PEANUTSECRET', now())`.catch(
        (error: unknown) => error,
      ),
    ];
    // The guard against a vacuous test: the raw errors do quote the text.
    expect(failures.map((e) => JSON.stringify([String(e), e], null, 0)).join()).toContain(
      'PEANUTSECRET',
    );

    let output = '';
    const stream = new Writable({
      write(chunk, _encoding, done) {
        output += String(chunk);
        done();
      },
    });
    const logger = createLogger('info', stream);
    for (const error of failures) {
      logger.error({ err: error }, 'Unhandled error');
      logger.child({}).error({ err: new Error(`saving: ${String(error)}`, { cause: error }) });
      const event = scrubEvent(
        {
          type: undefined,
          message: String(error),
          extra: { row: 'PEANUTSECRET' },
          exception: { values: [{ type: 'Error', value: String(error) }] },
        },
        { originalException: error },
      );
      expect(JSON.stringify(event)).not.toContain('PEANUTSECRET');
    }
    expect(output).not.toContain('PEANUTSECRET');
    expect(output).toContain('Database error');
    expect(output).toContain('hardening.test');
  });
});

describe('studio deletion', () => {
  it('keeps the couple grace and the history, and is journaled', async () => {
    const s = await studio();
    await subscribe(s.studioId);
    const couple = await account();
    const created = await s.client.post<{ id: string }>(
      `/studios/${s.studioId}/weddings`,
      weddingInput,
    );
    const weddingId = created.body.id;
    await t.db.weddingMember.create({
      data: { weddingId, userId: couple.userId, role: 'couple' },
    });
    await expect(t.app.get(StudiosService).delete(s.studioId, s.userId)).rejects.toMatchObject({
      details: { reason: 'subscription' },
    });
    await t.db.studioSubscription.updateMany({
      where: { studioId: s.studioId },
      data: { status: 'scheduled_cancel' },
    });
    // Deleting past the service would strand an active link.
    await expect(t.db.studio.delete({ where: { id: s.studioId } })).rejects.toThrow();

    await t.app.get(StudiosService).delete(s.studioId, s.userId);

    const link = await t.db.weddingStudioLink.findFirstOrThrow({ where: { weddingId } });
    expect(link).toMatchObject({ studioId: null, fullAccessAtUnlink: true });
    expect(link.unlinkedAt).not.toBeNull();
    const history = await t.db.activityLog.findMany({ where: { weddingId } });
    expect(history.map((h) => [h.action, h.studioId])).toContainEqual(['wedding.created', null]);
    expect(
      await t.db.deletionRequest.count({ where: { kind: 'studio', studioId: s.studioId } }),
    ).toBe(1);
    const view = await couple.client.get<{ plan: { source: string } }>(`/weddings/${weddingId}`);
    expect(view.body.plan.source).toBe('unlink_grace');
  });

  it('is refused while a wedding without a couple is linked', async () => {
    const s = await studio();
    await subscribe(s.studioId);
    const created = await s.client.post<{ id: string }>(
      `/studios/${s.studioId}/weddings`,
      weddingInput,
    );
    await t.db.studioSubscription.deleteMany({ where: { studioId: s.studioId } });
    await expect(t.app.get(StudiosService).delete(s.studioId, s.userId)).rejects.toMatchObject({
      details: { reason: 'weddings_without_couple', weddingIds: [created.body.id] },
    });
    expect(await t.db.studio.count({ where: { id: s.studioId } })).toBe(1);
  });

  it('records erasure of a guest and withdrawal of consent in the journal', async () => {
    for (const kind of ['guest', 'dietary_withdrawal'] as const) {
      const row = await t.db.deletionRequest.create({
        data: { kind, guestId: 'guest-1', executeAt: new Date() },
      });
      expect(row).toMatchObject({ kind, guestId: 'guest-1' });
    }
  });
});

describe('full plan through a studio', () => {
  async function linked(status: 'canceled' | 'paused' | 'active') {
    const s = await studio();
    await subscribe(s.studioId, status);
    const { id } = await wedding({ studioLinks: { create: { studioId: s.studioId } } });
    return { ...s, weddingId: id };
  }

  it.each(['canceled', 'paused'] as const)(
    'is not granted by a subscription that was %s throughout the link',
    async (status) => {
      const { weddingId } = await linked(status);
      expect((await t.app.get(Plans).forWedding(weddingId)).key).toBe('couple_free');
    },
  );

  it('is remembered from the periodic scan even if nobody opened the wedding', async () => {
    const { studioId, weddingId } = await linked('active');
    await t.app.get(CronRegistry).runAll();
    await t.db.studioSubscription.updateMany({ where: { studioId }, data: { status: 'paused' } });
    expect((await t.app.get(Plans).forWedding(weddingId)).source).toBe('studio_grace');
  });
});

describe('server-rendered calls', () => {
  it('do not move the session expiry, so a later browser call renews the cookie', async () => {
    const { client, userId } = await account();
    const stale = { lastSeenAt: new Date(Date.now() - 2 * DAY) };
    await t.db.session.updateMany({ where: { userId }, data: stale });
    const before = await t.db.session.findFirstOrThrow({ where: { userId } });

    const rendered = await client.request('GET', '/auth/me', undefined, {
      [SERVER_RENDER_HEADER]: '1',
    });
    expect(rendered.status).toBe(200);
    expect(rendered.headers.getSetCookie()).toEqual([]);
    const after = await t.db.session.findFirstOrThrow({ where: { userId } });
    expect(after.expiresAt).toEqual(before.expiresAt);

    const browser = await client.get('/auth/me');
    expect(browser.headers.getSetCookie().join()).toContain('wp_session=');
  });
});

describe('login limits per account', () => {
  const login = (email: string, ip: string, password = 'wrong-guess') =>
    t.client({ ip }).post('/auth/login', { email, password });

  it('bounds guessing spread over many addresses', async () => {
    const email = 'spread@example.test';
    await t.client().register(email);
    const statuses = await Promise.all(
      Array.from({ length: 105 }, (_, i) => login(email, `203.0.113.${i}`)),
    );
    expect(statuses.filter((r) => r.status === 401)).toHaveLength(100);
    expect(statuses.filter((r) => r.status === 429)).toHaveLength(5);
  });

  it('is not used up by refused calls of one blocked address', async () => {
    const email = 'victim@example.test';
    await t.client().register(email);
    for (let i = 0; i < 120; i += 1) await login(email, '203.0.113.200');
    expect((await login(email, '198.51.100.200', 'correct-horse-battery')).status).toBe(200);
  });

  it('counts a whole IPv6 /64 as one address', async () => {
    const statuses = [];
    for (let i = 1; i <= 11; i += 1) {
      statuses.push((await login('six@example.test', `2001:db8:1:2::${i}`)).status);
    }
    expect(statuses.at(-1)).toBe(429);
    expect((await login('six@example.test', '2001:db8:1:3::1')).status).toBe(401);
  });
});

describe('notification lease fencing', () => {
  const gate = () => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((ok, fail) => ([resolve, reject] = [ok, fail]));
    return { promise, resolve, reject };
  };

  /** The first holder's lease expires at once and a second one takes over. */
  async function takenOver(key: string) {
    const lease = t.app.get(NotificationLease);
    const ref = { key, kind: 'test' };
    const first = gate();
    const second = gate();
    let started = 0;
    const firstRun = lease.runOnce(ref, () => ((started += 1), first.promise), 0);
    await vi.waitFor(() => expect(started).toBe(1));
    const secondRun = lease.runOnce(ref, () => ((started += 1), second.promise), 300);
    await vi.waitFor(() => expect(started).toBe(2));
    const row = () => t.db.notificationLog.findUniqueOrThrow({ where: { key } });
    return { lease, ref, first, second, firstRun, secondRun, row };
  }

  it('lets a late failure of the old holder leave the new claim alone', async () => {
    const run = await takenOver('fence-failure');
    run.first.reject(new Error('late failure'));
    await expect(run.firstRun).rejects.toThrow('late failure');
    expect((await run.row()).leaseUntil.getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(await run.lease.runOnce(run.ref, async () => {})).toBe(false);
    run.second.resolve();
    await run.secondRun;
  });

  it('lets only the new holder mark the message sent', async () => {
    const run = await takenOver('fence-success');
    run.first.resolve();
    await run.firstRun;
    expect((await run.row()).status).toBe('pending');
    run.second.resolve();
    await run.secondRun;
    expect((await run.row()).status).toBe('sent');
  });
});

describe('queued mail', () => {
  it('presents one idempotency key to the provider on every attempt', async () => {
    const add = vi.spyOn(t.app.get(Queues), 'add');
    const send = vi.spyOn(t.app.get<MailProvider>(MAIL), 'send');
    send.mockRejectedValueOnce(new Error('provider down'));
    const message: MailMessage = { to: 'key@example.test', subject: 's', html: 'h', text: 't' };
    await t.app.get(Mailer).enqueue(message);
    // The retry waits half a minute, jittered, so five tries outlast a short outage.
    const queue = new Queue('mail', { connection: t.redis, prefix: 'wp' });
    await vi.waitFor(async () => expect(await queue.getDelayedCount()).toBe(1));
    const [delayed] = await queue.getDelayed();
    expect(delayed!.delay).toBeGreaterThanOrEqual(15_000);
    await queue.promoteJobs();
    await t.mailTo('key@example.test');
    await queue.close();
    const keys = send.mock.calls.map(([sent]) => sent.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    add.mockRestore();
    send.mockRestore();
  }, 20_000);
});

describe('archived dates', () => {
  it('cannot be chosen for a new wedding', async () => {
    const { client } = await account();
    const reply = await client.post('/weddings', { ...weddingInput, date: '2020-01-01' });
    expect([reply.status, errorCode(reply)]).toEqual([400, 'validation_failed']);
    for (const bad of [{ date: 'soon' }, { timezone: 'Mars/Base' }]) {
      expect((await client.post('/weddings', { ...weddingInput, ...bad })).status).toBe(400);
    }
    expect((await client.post('/weddings', 'null')).status).toBe(400);
  });

  it('leave the date correctable while everything else is read-only', async () => {
    const { client, userId } = await account();
    const { id } = await wedding({
      date: new Date('2020-01-01'),
      members: { create: { userId, role: 'couple' } },
    });
    expect(errorCode(await client.post(`/probe/weddings/${id}/settings`))).toBe('read_only');
    expect((await client.post(`/probe/weddings/${id}/date`)).status).toBe(201);
  });

  const reschedule = (weddingId: string, date: string) =>
    t.db.$transaction(async (tx) => {
      await t.app.get(Plans).assertReschedule(tx, weddingId, { date });
      await tx.wedding.update({ where: { id: weddingId }, data: { date: new Date(date) } });
    });

  it('come back to life only within the owner quota, also in parallel', async () => {
    const { userId } = await account();
    const archived = () =>
      wedding({ date: new Date('2020-01-01'), members: { create: { userId, role: 'couple' } } });
    const [a, b] = [await archived(), await archived()];
    await expect(reschedule(a.id, '2021-01-01')).rejects.toMatchObject({
      code: 'validation_failed',
    });
    const results = await Promise.allSettled([
      reschedule(a.id, '2030-01-01'),
      reschedule(b.id, '2030-01-01'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'plan_limit_reached' },
    });
    // Moving the wedding that is now active needs no free slot.
    const winner = results[0]!.status === 'fulfilled' ? a : b;
    await expect(reschedule(winner.id, '2030-02-01')).resolves.toBeUndefined();
  });
});

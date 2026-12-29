import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { NotificationLease } from '../../src/infra/notification-lease.js';
import { BrevoReceipts } from '../../src/providers/mail/brevo-receipts.js';
import { BrevoMail } from '../../src/providers/mail/brevo.js';
import { MailOutcomeUnknown, MailRateLimited } from '../../src/providers/mail/mail.js';
import { startTestApp, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

function fixture() {
  const logical = 'reminder:private@x.test:' + randomUUID();
  const key = 'brevo:' + createHash('sha256').update(logical).digest('hex');
  const fetcher = vi.fn<typeof fetch>();
  const provider = new BrevoReceipts(t.db, new BrevoMail('secret', 'from@x.test', fetcher));
  const send = () =>
    provider.send({
      idempotencyKey: logical,
      to: 'private@x.test',
      subject: 's',
      html: 'h',
      text: 't',
    });
  const row = () => t.db.notificationLog.findUnique({ where: { key } });
  const age = (seconds: number) => t.db.$executeRaw`
    UPDATE "NotificationLog" SET "createdAt" = now() - make_interval(secs => ${seconds}::int),
      "leaseUntil" = now() - interval '1 second' WHERE "key" = ${key}`;
  const ids = () =>
    fetcher.mock.calls.map(([, init]) => JSON.parse(String(init!.body)).headers.idempotencyKey);
  return { send, row, age, ids, fetcher, key };
}

function holdResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const messageId = '<real-id@relay.example>';
const accepted = () => Response.json({ messageId }, { status: 201 });
const refused = () => new Response('{}', { status: 429 });
const ambiguous = () => new Response('broken', { status: 503 });

it('commits one claim before HTTP, excludes overlapping sends and replays confirmed receipts', async () => {
  const f = fixture();
  const held = holdResponse();
  f.fetcher.mockReturnValue(held.promise);
  const first = f.send();
  await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
  const row = (await f.row())!;
  expect(row).toMatchObject({
    kind: 'brevo',
    weddingId: null,
    status: 'pending',
    attempts: 1,
    id: f.ids()[0],
  });
  expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(row.leaseUntil.getTime() - row.createdAt.getTime()).toBe(60_000);
  expect(JSON.stringify(row)).not.toContain('private');
  await expect(f.send()).rejects.toThrow('in progress');
  held.resolve(accepted());
  expect(await first).toEqual({ id: messageId });
  await f.age(86400);
  expect(await f.send()).toEqual({ id: messageId });
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});

it('allows one winner of an insert race', async () => {
  const f = fixture();
  const held = holdResponse();
  f.fetcher.mockReturnValue(held.promise);
  const attempts = [f.send(), f.send()];
  await expect(Promise.race(attempts)).rejects.toThrow('in progress');
  held.resolve(accepted());
  expect((await Promise.allSettled(attempts)).filter((r) => r.status === 'fulfilled')).toHaveLength(
    1,
  );
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});

it('rotates a possibly burned UUID after the first 429', async () => {
  const f = fixture();
  f.fetcher.mockResolvedValueOnce(refused()).mockResolvedValueOnce(accepted());
  await expect(f.send()).rejects.toBeInstanceOf(MailRateLimited);
  expect(await f.row()).toBeNull();
  expect(await f.send()).toEqual({ id: messageId });
  expect(new Set(f.ids()).size).toBe(2);
  expect(await f.row()).toMatchObject({ attempts: 1, status: 'sent' });
});

it('keeps a 201 with the recipient in the id pending without storing it', async () => {
  const f = fixture();
  f.fetcher
    .mockResolvedValueOnce(Response.json({ messageId: '<private@x.test>' }, { status: 201 }))
    .mockResolvedValueOnce(accepted());
  await expect(f.send()).rejects.toThrow(/^Brevo HTTP 201$/);
  expect(await f.row()).toMatchObject({ status: 'pending', providerMessageId: null });
  expect(await f.send()).toEqual({ id: messageId });
  expect(f.ids()).toEqual([f.ids()[0], f.ids()[0]]);
});

it('never reports a duplicate after a 5xx as accepted', async () => {
  const f = fixture();
  f.fetcher
    .mockResolvedValueOnce(ambiguous())
    .mockResolvedValueOnce(Response.json({ code: 'duplicate_parameter' }, { status: 409 }));
  await expect(f.send()).rejects.toThrow('503');
  await expect(f.send()).rejects.toBeInstanceOf(MailOutcomeUnknown);
  expect(f.ids()[0]).toBe(f.ids()[1]);
  expect(await f.row()).toMatchObject({ status: 'pending', providerMessageId: null, attempts: 2 });
});

it('recovers a confirmed receipt when the business lease was never committed', async () => {
  const f = fixture();
  f.fetcher.mockResolvedValueOnce(accepted());
  const lease = t.app.get(NotificationLease);
  const ref = { key: randomUUID(), kind: 'delivery' };
  await expect(
    lease.runOnce(ref, async () => {
      await f.send();
      throw new Error('worker stopped');
    }),
  ).rejects.toThrow('worker stopped');
  await f.age(3600);
  expect(await lease.runOnce(ref, async () => (await f.send()).id)).toBe(true);
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  expect(await t.db.notificationLog.findUnique({ where: { key: ref.key } })).toMatchObject({
    status: 'sent',
    providerMessageId: messageId,
  });
});

it('does not rotate on a second-dispatch 429 or turn a duplicate into success', async () => {
  const f = fixture();
  f.fetcher
    .mockResolvedValueOnce(ambiguous())
    .mockResolvedValueOnce(refused())
    .mockResolvedValueOnce(Response.json({ code: 'duplicate_parameter' }, { status: 400 }));
  await expect(f.send()).rejects.toThrow('503');
  await expect(f.send()).rejects.toBeInstanceOf(MailRateLimited);
  expect(await f.row()).toMatchObject({ attempts: 2, status: 'pending' });
  await expect(f.send()).rejects.toBeInstanceOf(MailOutcomeUnknown);
  expect(await f.row()).toMatchObject({ attempts: 3, status: 'pending', providerMessageId: null });
  expect(new Set(f.ids()).size).toBe(1);
});

it.each([1499, 1500, 1501, 1740, 1800, 1860, 86400])(
  'limits takeover of a lost response at %s seconds',
  async (seconds) => {
    const f = fixture();
    f.fetcher.mockRejectedValueOnce(new Error('timed out')).mockResolvedValueOnce(accepted());
    await expect(f.send()).rejects.toThrow('request failed');
    await f.age(seconds);
    if (seconds < 1500) {
      expect(await f.send()).toEqual({ id: messageId });
      expect(f.ids()).toEqual([f.ids()[0], f.ids()[0]]);
      expect(await f.row()).toMatchObject({ status: 'sent', attempts: 2 });
    } else {
      await expect(f.send()).rejects.toBeInstanceOf(MailOutcomeUnknown);
      expect(f.fetcher).toHaveBeenCalledTimes(1);
      expect(await f.row()).toMatchObject({ status: 'pending', attempts: 1 });
    }
  },
);

it.each(['taken over', 'short lease', 'past cutoff'])(
  'rechecks a delayed first dispatch before HTTP (%s)',
  async (delay) => {
    const f = fixture();
    const execute = t.db.$executeRaw.bind(t.db);
    const insert = vi.spyOn(t.db, '$executeRaw').mockImplementationOnce((async (...args) => {
      const count = await execute(...args);
      await t.db.notificationLog.update({
        where: { key: f.key },
        data: {
          attempts: delay === 'taken over' ? 2 : 1,
          leaseUntil: delay === 'short lease' ? new Date(Date.now() + 10_000) : undefined,
          createdAt: delay === 'past cutoff' ? new Date(0) : undefined,
        },
      });
      return count;
    }) as typeof execute);
    try {
      await expect(f.send()).rejects.toThrow(
        delay === 'past cutoff' ? MailOutcomeUnknown : 'in progress',
      );
      expect(f.fetcher).not.toHaveBeenCalled();
    } finally {
      insert.mockRestore();
    }
  },
);

it.each([
  { delay: 11_000, age: 1490, error: MailOutcomeUnknown },
  { delay: 46_000, age: 0, error: 'in progress' },
  { delay: 61_000, age: 0, error: 'in progress' },
])(
  'does not POST when the final SELECT result is delayed by $delay ms',
  async ({ delay, age, error }) => {
    const f = fixture();
    if (age) {
      f.fetcher.mockResolvedValueOnce(ambiguous());
      await expect(f.send()).rejects.toThrow('503');
      await f.age(age);
      f.fetcher.mockClear();
    }
    f.fetcher.mockResolvedValueOnce(accepted());
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, 'now');
    const query = t.db.$queryRaw.bind(t.db);
    const select = vi.spyOn(t.db, '$queryRaw').mockImplementationOnce((async (...args) => {
      const result = await query(...args);
      clock.mockImplementation(() => now() + delay);
      return result;
    }) as typeof query);
    try {
      await expect(f.send()).rejects.toThrow(error);
      expect(f.fetcher).not.toHaveBeenCalled();
    } finally {
      select.mockRestore();
      clock.mockRestore();
    }
  },
);

it('does not retry when the row lock is released after the cutoff', async () => {
  const f = fixture();
  f.fetcher.mockResolvedValueOnce(ambiguous()).mockResolvedValueOnce(accepted());
  await expect(f.send()).rejects.toThrow('503');
  await f.age(1499);

  let retry!: ReturnType<typeof f.send>;
  await t.db.$transaction(async (tx) => {
    const [owner] = await tx.$queryRaw<{ pid: number }[]>`
      SELECT pg_backend_pid() AS pid FROM "NotificationLog" WHERE "key" = ${f.key} FOR UPDATE`;
    retry = f.send();
    await vi.waitFor(async () => {
      const waiting = await t.db.$queryRaw`
        SELECT 1 FROM pg_stat_activity WHERE ${owner!.pid} = ANY(pg_blocking_pids(pid))`;
      expect(waiting).toHaveLength(1);
    });
    await tx.$queryRaw`SELECT 1 FROM pg_sleep(1)`;
  });
  await expect(retry).rejects.toBeInstanceOf(MailOutcomeUnknown);
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  expect(await f.row()).toMatchObject({ status: 'pending', attempts: 1 });
});

it.each([accepted, refused, ambiguous])(
  'fences the first dispatch after a takeover (%s)',
  async (reply) => {
    const f = fixture();
    const held = holdResponse();
    f.fetcher
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce(
        Response.json({ messageId: '<second@relay.example>' }, { status: 201 }),
      );
    const late = f.send();
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
    await f.age(61);
    expect(await f.send()).toEqual({ id: '<second@relay.example>' });
    const before = await f.row();
    held.resolve(reply());
    await Promise.allSettled([late]);
    expect(await f.row()).toEqual(before);
    expect(before).toMatchObject({
      status: 'sent',
      providerMessageId: '<second@relay.example>',
      attempts: 2,
    });
  },
);

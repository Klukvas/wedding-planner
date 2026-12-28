import { EXPECTED_USER_HEADER } from '@wp/core/http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScene, payload, signUp } from './floor-fixtures.js';
import { errorCode, startTestApp, weddingInput, type Client, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

interface WeddingBody {
  id: string;
  role: string;
  archived: boolean;
  plan: { key: string; source: string };
  access: Record<string, { write: boolean; delete: boolean }>;
}

async function couple(email: string) {
  const client = t.client();
  const userId = await client.register(email);
  const created = await client.post<WeddingBody>('/weddings', weddingInput);
  expect(created.status).toBe(201);
  return { client, userId, weddingId: created.body.id };
}

async function studio(email: string, subscribed = true) {
  const client = t.client();
  const userId = await client.register(email);
  const created = await client.post<{ id: string }>('/studios', { name: 'Studio', isVenue: true });
  expect(created.status).toBe(201);
  const studioId = created.body.id;
  if (subscribed) await subscribe(studioId);
  return { client, userId, studioId };
}

const subscribe = (studioId: string) =>
  t.db.studioSubscription.create({
    data: {
      studioId,
      planKey: 'studio_start',
      interval: 'month',
      currency: 'USD',
      status: 'active',
      provider: 'fake',
      providerSubscriptionId: `sub_${studioId}`,
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    },
  });

const open = (client: Client, id: string) => client.get<WeddingBody>(`/weddings/${id}`);

describe('floor editor account', () => {
  it('refuses another editor’s cookie on reads and writes, even with access and valid CSRF', async () => {
    const scene = await createScene(t, { hall: { widthCm: 2000 } });
    const other = await signUp(t);
    await t.db.weddingMember.create({
      data: {
        weddingId: scene.weddingId,
        userId: other.userId,
        role: 'helper',
        sections: ['seating'],
      },
    });
    const floor = `${scene.base}/floor`;
    const { plan } = await payload(scene);
    const headers = {
      [EXPECTED_USER_HEADER]: scene.userId,
      'if-match': `"${plan.settingsRevision}"`,
    };
    const change = { widthCm: 2400 };
    for (const reply of [
      await other.client.request('GET', floor, undefined, headers),
      await other.client.request('PATCH', floor, change, headers),
    ]) {
      expect([reply.status, errorCode(reply)]).toEqual([401, 'unauthenticated']);
      expect(reply.headers.getSetCookie()).toEqual([]);
    }
    expect((await payload(scene)).plan).toEqual(plan);
    expect((await scene.client.request('GET', floor, undefined, headers)).status).toBe(200);
    expect((await scene.client.request('PATCH', floor, change, headers)).status).toBe(200);
    expect((await payload(scene)).plan.widthCm).toBe(2400);
  });
});

describe('couple', () => {
  it('owns the wedding and starts on the free plan', async () => {
    const { client, weddingId } = await couple('a@example.test');
    const reply = await open(client, weddingId);
    expect(reply.body).toMatchObject({
      role: 'couple',
      archived: false,
      plan: { key: 'couple_free', source: 'free' },
    });
    expect(reply.body.access.budget).toEqual({ write: true, delete: true });
    const list = await client.get<{ weddings: unknown[] }>('/weddings');
    expect(list.body.weddings).toHaveLength(1);
    expect(await t.db.activityLog.count({ where: { weddingId, action: 'wedding.created' } })).toBe(
      1,
    );
  });

  it('runs one active wedding, also under parallel requests', async () => {
    const client = t.client();
    await client.register('double@example.test');
    const replies = await Promise.all([
      client.post('/weddings', weddingInput),
      client.post('/weddings', weddingInput),
      client.post('/weddings', weddingInput),
    ]);
    expect(replies.map((r) => r.status).sort()).toEqual([201, 403, 403]);
    expect(errorCode(replies.find((r) => r.status === 403)!)).toBe('plan_limit_reached');
  });

  it('is invisible to strangers and closed to anonymous callers', async () => {
    const { weddingId } = await couple('b@example.test');
    const stranger = await couple('c@example.test');
    const foreign = await open(stranger.client, weddingId);
    const missing = await open(stranger.client, 'no-such-wedding');
    expect([foreign.status, errorCode(foreign)]).toEqual([404, 'not_found']);
    expect(missing.body).toEqual(foreign.body);
    expect((await open(t.client(), weddingId)).status).toBe(401);
  });

  it('gets the full plan from a paid purchase and loses it on refund', async () => {
    const { client, userId, weddingId } = await couple('paid@example.test');
    const payment = await t.db.payment.create({
      data: {
        weddingId,
        userId,
        planKey: 'couple_full',
        interval: 'once',
        currency: 'UAH',
        amountMinor: 99900,
        provider: 'fake',
        requestId: 'req-paid',
        status: 'paid',
      },
    });
    expect((await open(client, weddingId)).body.plan).toEqual({
      key: 'couple_full',
      source: 'purchase',
    });
    await t.db.payment.update({ where: { id: payment.id }, data: { status: 'refunded' } });
    expect((await open(client, weddingId)).body.plan.key).toBe('couple_free');
  });

  it('shows an old wedding as read-only', async () => {
    const { client, weddingId } = await couple('old@example.test');
    await t.db.wedding.update({ where: { id: weddingId }, data: { date: new Date('2020-01-01') } });
    const reply = await open(client, weddingId);
    expect(reply.body.archived).toBe(true);
    expect(reply.body.access.guests).toEqual({ write: false, delete: false });
  });
});

describe('helper', () => {
  it('sees only granted sections and never the budget', async () => {
    const owner = await couple('d@example.test');
    const helper = t.client();
    const helperId = await helper.register('mum@example.test');
    await t.db.weddingMember.create({
      data: {
        weddingId: owner.weddingId,
        userId: helperId,
        role: 'helper',
        sections: ['seating', 'budget'],
      },
    });
    const reply = await open(helper, owner.weddingId);
    expect(reply.body.role).toBe('helper');
    expect(Object.keys(reply.body.access).sort()).toEqual(['overview', 'seating']);
  });
});

describe('studio', () => {
  it('cannot create weddings without a subscription', async () => {
    const { client, studioId } = await studio('s0@example.test', false);
    const reply = await client.post(`/studios/${studioId}/weddings`, weddingInput);
    expect([reply.status, errorCode(reply)]).toEqual([403, 'read_only']);
  });

  it('manages its weddings, goes read-only on lapse and loses access on unlink', async () => {
    const { client, studioId } = await studio('s1@example.test');
    const created = await client.post<WeddingBody>(`/studios/${studioId}/weddings`, weddingInput);
    expect(created.status).toBe(201);
    const id = created.body.id;
    let view = (await open(client, id)).body;
    expect(view).toMatchObject({ role: 'studio', plan: { key: 'couple_full', source: 'studio' } });
    expect(view.access.guests?.write).toBe(true);
    expect(view.access.billing?.write).toBe(false);

    await t.db.studioSubscription.updateMany({ where: { studioId }, data: { status: 'expired' } });
    view = (await open(client, id)).body;
    expect(view.access.guests).toEqual({ write: false, delete: false });
    // Guests keep their Full features until 30 days after the wedding.
    expect(view.plan.source).toBe('studio_grace');

    await t.db.weddingStudioLink.updateMany({
      where: { weddingId: id },
      data: { unlinkedAt: new Date(), fullAccessAtUnlink: true, dateAtUnlink: new Date() },
    });
    expect((await open(client, id)).status).toBe(404);
  });

  it('keeps one active link per wedding', async () => {
    const first = await studio('s2@example.test');
    const second = await studio('s3@example.test');
    const created = await first.client.post<WeddingBody>(
      `/studios/${first.studioId}/weddings`,
      weddingInput,
    );
    await expect(
      t.db.weddingStudioLink.create({
        data: { weddingId: created.body.id, studioId: second.studioId },
      }),
    ).rejects.toThrow();
  });

  it('hides a foreign studio and limits active weddings by plan', async () => {
    const owner = await studio('s4@example.test');
    const stranger = await studio('s5@example.test');
    const foreign = await stranger.client.get(`/studios/${owner.studioId}`);
    expect(foreign.status).toBe(404);
    expect(
      (await stranger.client.post(`/studios/${owner.studioId}/weddings`, weddingInput)).status,
    ).toBe(404);

    const url = `/studios/${owner.studioId}/weddings`;
    for (let i = 0; i < 10; i += 1) {
      expect((await owner.client.post(url, weddingInput)).status).toBe(201);
    }
    expect(errorCode(await owner.client.post(url, weddingInput))).toBe('plan_limit_reached');
  });
});

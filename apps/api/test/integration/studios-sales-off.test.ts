import type { StudioBillingDto } from '@wp/core/contracts/billing';
import type { WeddingTeamDto } from '@wp/core/contracts/team';
import { hashToken, randomSecret } from '@wp/core/tokens';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { couple, ok } from './fixtures.js';
import { startTestApp, type TestApp } from './harness.js';
import { accept, join, person, subscribe, weddingTeam } from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp({ env: { PAYMENTS_DRIVER: 'off', FEATURE_ANNUAL_BILLING: 'on' } });
});
afterAll(() => t.close());

const disabled = {
  status: 403,
  body: { error: { code: 'feature_unavailable', details: { reason: 'sales_disabled' } } },
};

async function existingStudio() {
  const owner = await person(t, 'owner');
  const { id } = await t.db.studio.create({
    data: { name: 'Studio', members: { create: { userId: owner.userId, role: 'owner' } } },
  });
  await subscribe(t, id);
  return { ...owner, studioId: id, base: `/studios/${id}` };
}

it('does not create a studio or its owner membership', async () => {
  const owner = await person(t, 'new');
  expect(await owner.client.post('/studios', { name: 'New Studio', isVenue: false })).toMatchObject(
    disabled,
  );
  expect(await t.db.studioMember.count({ where: { userId: owner.userId } })).toBe(0);
  expect(await t.db.studio.count({ where: { name: 'New Studio' } })).toBe(0);
});

it('blocks inviting an organiser, resending and claiming an existing link', async () => {
  const f = await couple(t, 'couple@example.test');
  const owner = await existingStudio();
  const path = weddingTeam(f.weddingId);
  const team = await ok(f.client.get<WeddingTeamDto>(`${f.base}/team`));
  expect(team.can).toMatchObject({ inviteStudio: false, inviteHelper: true, inviteCouple: true });
  const input = { kind: 'studio_link', email: owner.email } as const;
  expect(await f.client.post(path, input)).toMatchObject(disabled);
  expect(await t.db.teamInvite.count({ where: { weddingId: f.weddingId } })).toBe(0);

  const token = randomSecret();
  const invite = await t.db.teamInvite.create({
    data: {
      ...input,
      weddingId: f.weddingId,
      invitedByUserId: f.userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  expect(await f.client.post(`${path}/${invite.id}/resend`)).toMatchObject(disabled);
  expect(await accept(owner, token, owner.studioId)).toMatchObject(disabled);
  expect(await t.db.teamInvite.findUnique({ where: { id: invite.id } })).toEqual(invite);
  expect(await t.db.weddingStudioLink.count({ where: { weddingId: f.weddingId } })).toBe(0);
  expect(await ok(t.client().post('/team-invites/preview', { token }))).toMatchObject({
    kind: 'studio_link',
  });
  const counters = [`invite:user:${f.userId}`, `invite:to:${owner.email}`].map(
    (key) => `rl:${hashToken(key).slice(0, 32)}:a`,
  );
  expect(await t.redis.mget(...counters)).toEqual([null, null]);
  await ok(f.client.post(path, { kind: 'couple', email: owner.email }), 201);
  expect(await t.redis.mget(...counters)).toEqual(['1', '1']);
});

it('keeps existing subscriptions visible but closes every studio billing action', async () => {
  const s = await existingStudio();
  const where = { studioId: s.studioId };
  await t.db.studioSubscription.updateMany({ where, data: { providerCustomerId: 'customer' } });
  const before = await t.db.studioSubscription.findMany({ where });
  const path = `${s.base}/billing`;
  const billing = await ok(s.client.get<StudioBillingDto>(path));
  expect(billing).toMatchObject({
    salesEnabled: false,
    subscription: { planKey: 'studio_brand', active: true },
    portalAvailable: false,
    annualBilling: false,
  });
  expect(billing.plans).toHaveLength(3);
  expect(billing.plans.flatMap((p) => p.prices)).toEqual([]);
  const plan = { planKey: 'studio_pro', interval: 'year' };
  expect(await s.client.post(`${path}/checkout`, { ...plan, replace: true })).toMatchObject(
    disabled,
  );
  expect(await s.client.post(`${path}/change-plan`, plan)).toMatchObject(disabled);
  expect(await s.client.post(`${path}/cancel`)).toMatchObject(disabled);
  expect(await s.client.post(`${path}/portal`)).toMatchObject(disabled);
  expect(await t.redis.exists(`rl:${hashToken('billing:' + s.userId).slice(0, 32)}:a`)).toBe(0);
  expect(await t.db.payment.count({ where })).toBe(0);
  expect(await t.db.studioSubscription.findMany({ where })).toEqual(before);
});

it('lets an existing studio invite, admit and remove a team member', async () => {
  const s = await existingStudio();
  const member = await person(t, 'member');
  await join(t, s, `${s.base}/team/invites`, member);
  expect(await ok(member.client.get(s.base))).toMatchObject({
    role: 'member',
    subscriptionActive: true,
  });
  const { id } = await t.db.studioMember.findFirstOrThrow({
    where: { studioId: s.studioId, userId: member.userId },
  });
  await ok(s.client.request('DELETE', `${s.base}/team/members/${id}`));
  expect((await member.client.get(s.base)).status).toBe(404);
});

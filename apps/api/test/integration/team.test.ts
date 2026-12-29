import type {
  InvitePreviewDto,
  InviteDto,
  StudioTeamDto,
  UnlinkConsequencesDto,
  WeddingTeamDto,
} from '@wp/core/contracts/team';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { couple, ok } from './fixtures.js';
import { errorCode, startTestApp, weddingInput, type Reply, type TestApp } from './harness.js';
import {
  accept,
  join,
  lapse,
  mailedToken,
  person,
  studio,
  studioWedding,
  subscribe,
  verify,
  weddingTeam,
  type Person,
} from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const outcome = (reply: Reply) => [reply.status, errorCode(reply)];
const reason = (reply: Reply) =>
  (reply.body as { error: { details: { reason: string } } }).error.details.reason;

const teamOf = (who: Person, weddingId: string) =>
  ok(who.client.get<WeddingTeamDto>(`/weddings/${weddingId}/team`));
const remove = (who: Person, path: string) => who.client.request('DELETE', path);
const invite = (who: Person, weddingId: string, body: object) =>
  who.client.post<InviteDto>(weddingTeam(weddingId), body);

/** A couple with a confirmed address, so that they can invite. */
async function pair(): Promise<Person & { weddingId: string }> {
  const who = await person(t, 'couple');
  const { id } = await ok(who.client.post<{ id: string }>('/weddings', weddingInput), 201);
  return { ...who, weddingId: id };
}

const memberOf = async (who: Person, weddingId: string, email: string) =>
  (await teamOf(who, weddingId)).members.find((m) => m.email === email)!;

describe('a studio inviting the couple', () => {
  it('lets a new account accept and become the owner of the wedding', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const email = 'new-couple@example.test';
    await ok(invite(s, weddingId, { kind: 'couple', email }), 201);
    const token = await mailedToken(t, email);

    const preview = await ok(t.client().post<InvitePreviewDto>('/team-invites/preview', { token }));
    expect(preview).toMatchObject({ kind: 'couple', email: 'n***@example.test' });

    const client = t.client();
    const userId = await client.register(email);
    const who = { client, userId, email };
    expect(outcome(await accept(who, token))).toEqual([403, 'email_not_verified']);
    await verify(t, userId);
    await ok(accept(who, token));
    const team = await teamOf(who, weddingId);
    expect(team.members).toMatchObject([{ role: 'couple', you: true }]);
    expect(team.studio?.id).toBe(s.studioId);
    // Only one partner is the studio's to invite.
    expect(
      outcome(await invite(s, weddingId, { kind: 'couple', email: 'x@example.test' })),
    ).toEqual([403, 'forbidden']);
  });

  it('refuses the wrong address, a reused link, an expired and a revoked one', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const invited = await person(t, 'invited');
    const thief = await person(t, 'thief');
    await ok(invite(s, weddingId, { kind: 'couple', email: invited.email }), 201);
    const token = await mailedToken(t, invited.email);

    // Forwarding the letter gives nothing, and does not spend the invitation.
    expect(outcome(await accept(thief, token))).toEqual([403, 'invite_email_mismatch']);
    expect(outcome(await accept({ ...thief, client: t.client() }, token))).toEqual([
      401,
      'unauthenticated',
    ]);
    const results = await Promise.all([accept(invited, token), accept(invited, token)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 410].sort());
    const again = await accept(invited, token);
    expect([errorCode(again), reason(again)]).toEqual(['token_invalid', 'used']);
    expect(await t.db.weddingMember.count({ where: { weddingId } })).toBe(1);

    const partner = await person(t, 'partner');
    const first = await ok(
      invite(invited, weddingId, { kind: 'couple', email: partner.email }),
      201,
    );
    const old = await mailedToken(t, partner.email);
    await ok(invited.client.post(`${weddingTeam(weddingId)}/${first.id}/resend`));
    const fresh = await mailedToken(t, partner.email, 2);
    expect(reason(await accept(partner, old))).toBe('unknown');

    await t.db.teamInvite.update({
      where: { id: first.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(reason(await accept(partner, fresh))).toBe('expired');
    expect((await teamOf(invited, weddingId)).invites).toMatchObject([{ expired: true }]);

    await t.db.teamInvite.update({
      where: { id: first.id },
      data: { expiresAt: new Date(Date.now() + 86_400_000) },
    });
    expect((await remove(invited, `${weddingTeam(weddingId)}/${first.id}`)).status).toBe(204);
    expect(reason(await accept(partner, fresh))).toBe('revoked');
  });

  it('expires after fourteen days', async () => {
    const owner = await pair();
    const sent = await ok(
      invite(owner, owner.weddingId, { kind: 'helper', email: 'later@example.test' }),
      201,
    );
    const days = (Date.parse(sent.expiresAt) - Date.parse(sent.createdAt)) / 86_400_000;
    expect(Math.round(days)).toBe(14);
  });
});

describe('the couple and their helpers', () => {
  it('has two partners at most, also under parallel invitations', async () => {
    // Only the owner can invite the other partner, and three invitations sometimes run one
    // after another, so the race is run on several new weddings.
    for (let round = 0; round < 5; round += 1) {
      const owner = await pair();
      const replies = await Promise.all(
        ['p1', 'p2', 'p3'].map((n) =>
          invite(owner, owner.weddingId, { kind: 'couple', email: `${n}-${round}@example.test` }),
        ),
      );
      expect(replies.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect(errorCode(replies.find((r) => r.status === 409)!)).toBe('limit_reached');
    }
  });

  it('adds the partner, who cannot be the only one to walk out', async () => {
    const owner = await pair();
    const partner = await person(t, 'second');
    expect((await remove(owner, `/weddings/${owner.weddingId}/team/me`)).status).toBe(409);
    await join(t, owner, weddingTeam(owner.weddingId), partner, { kind: 'couple' });
    expect((await remove(owner, `/weddings/${owner.weddingId}/team/me`)).status).toBe(204);
    expect((await owner.client.get(`/weddings/${owner.weddingId}`)).status).toBe(404);
    expect((await teamOf(partner, owner.weddingId)).members).toHaveLength(1);
  });

  it('gives a helper the chosen sections only, dietary off by default', async () => {
    const owner = await pair();
    const base = `/weddings/${owner.weddingId}`;
    const helper = await person(t, 'helper');
    await join(t, owner, weddingTeam(owner.weddingId), helper, {
      kind: 'helper',
      sections: ['guests'],
    });
    const access = async () =>
      (await ok(helper.client.get<{ access: Record<string, unknown> }>(base))).access;
    expect(Object.keys(await access()).sort()).toEqual(['guests', 'overview']);

    const member = await memberOf(owner, owner.weddingId, helper.email);
    await ok(
      owner.client.patch(`${base}/team/members/${member.id}`, { sections: ['seating', 'dietary'] }),
    );
    expect(Object.keys(await access()).sort()).toEqual(['dietary', 'overview', 'seating']);
    expect(outcome(await helper.client.get(`${base}/guests`))).toEqual([403, 'forbidden']);
    expect(outcome(await helper.client.get(`${base}/team`))).toEqual([403, 'forbidden']);
    expect(
      outcome(
        await owner.client.patch(`${base}/team/members/${member.id}`, { sections: ['budget'] }),
      ),
    ).toEqual([400, 'validation_failed']);

    expect((await remove(helper, `${base}/team/me`)).status).toBe(204);
    expect((await helper.client.get(base)).status).toBe(404);
  });

  it('cuts access the moment a helper is removed, with the invitations they sent', async () => {
    const owner = await pair();
    const helper = await person(t, 'removed');
    await join(t, owner, weddingTeam(owner.weddingId), helper, { kind: 'helper', sections: [] });
    const member = await memberOf(owner, owner.weddingId, helper.email);
    const base = `/weddings/${owner.weddingId}`;
    expect((await helper.client.get(base)).status).toBe(200);
    expect((await remove(owner, `${base}/team/members/${member.id}`)).status).toBe(204);
    expect((await helper.client.get(base)).status).toBe(404);
  });

  it('asks for a confirmed address before mailing anybody', async () => {
    const f = await couple(t, 'unverified@example.test');
    await t.db.user.update({
      where: { email: 'unverified@example.test' },
      data: { emailVerifiedAt: null },
    });
    expect(
      outcome(await f.client.post(weddingTeam(f.weddingId), { kind: 'helper', email: 'a@b.test' })),
    ).toEqual([403, 'email_not_verified']);
  });

  it('keeps one wedding per couple when an existing account accepts another', async () => {
    const busy = await pair();
    const other = await pair();
    await ok(invite(other, other.weddingId, { kind: 'couple', email: busy.email }), 201);
    const reply = await accept(busy, await mailedToken(t, busy.email));
    expect(outcome(reply)).toEqual([403, 'plan_limit_reached']);
    // Refused, so the invitation is still there to use.
    expect((await teamOf(other, other.weddingId)).invites).toHaveLength(1);
  });
});

describe('the studio team', () => {
  const studioTeam = (path: string) => `${path}/team/invites`;

  it('is limited by the plan, under parallel invitations too', async () => {
    for (const [plan, size] of [
      ['studio_start', 1],
      ['studio_pro', 3],
    ] as const) {
      const s = await studio(t, plan);
      const replies = await Promise.all(
        [1, 2, 3, 4].map((n) =>
          s.client.post(studioTeam(s.base), { email: `seat${n}-${plan}@example.test` }),
        ),
      );
      expect(replies.filter((r) => r.status === 201)).toHaveLength(size - 1);
      expect(new Set(replies.filter((r) => r.status !== 201).map((r) => errorCode(r)))).toEqual(
        new Set(['plan_limit_reached']),
      );
    }
  });

  it('lets members work but not manage, and drops them at once', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const member = await person(t, 'member');
    await join(t, s, studioTeam(s.base), member);
    expect((await member.client.get(`${s.base}/weddings`)).status).toBe(200);
    expect((await member.client.get(`/weddings/${weddingId}`)).status).toBe(200);
    for (const reply of [
      await member.client.post(studioTeam(s.base), { email: 'n@example.test' }),
      await member.client.patch(s.base, { name: 'Mine' }),
      await member.client.patch(`${s.base}/brand`, { accentColor: null }),
      await member.client.post(`${s.base}/team/transfer`, { memberId: 'x' }),
    ]) {
      expect(outcome(reply)).toEqual([403, 'forbidden']);
    }

    const team = await ok(s.client.get<StudioTeamDto>(`${s.base}/team`));
    const row = team.members.find((m) => m.role === 'member')!;
    const owner = team.members.find((m) => m.role === 'owner')!;
    expect((await remove(s, `${s.base}/team/members/${owner.id}`)).status).toBe(409);
    expect((await remove(s, `${s.base}/team/me`)).status).toBe(409);
    expect((await remove(s, `${s.base}/team/members/${row.id}`)).status).toBe(200);
    expect((await member.client.get(`${s.base}/weddings`)).status).toBe(404);
    expect((await member.client.get(`/weddings/${weddingId}`)).status).toBe(404);
  });

  it('can be handed over, leaving exactly one owner', async () => {
    const s = await studio(t);
    const a = await person(t, 'heir');
    const b = await person(t, 'other');
    await join(t, s, studioTeam(s.base), a);
    await join(t, s, studioTeam(s.base), b);
    const team = await ok(s.client.get<StudioTeamDto>(`${s.base}/team`));
    const id = (email: string) => team.members.find((m) => m.email === email)!.id;
    await Promise.all(
      [a, b].map((next) => s.client.post(`${s.base}/team/transfer`, { memberId: id(next.email) })),
    );
    expect(await t.db.studioMember.count({ where: { studioId: s.studioId, role: 'owner' } })).toBe(
      1,
    );
    expect(outcome(await s.client.post(studioTeam(s.base), { email: 'z@example.test' }))).toEqual([
      403,
      'forbidden',
    ]);
    expect((await remove(s, `${s.base}/team/me`)).status).toBe(204);
  });

  it('can be trimmed after the subscription ends', async () => {
    const s = await studio(t);
    const member = await person(t, 'late');
    await join(t, s, studioTeam(s.base), member);
    await lapse(t, s.studioId);
    expect(outcome(await s.client.post(studioTeam(s.base), { email: 'q@example.test' }))).toEqual([
      403,
      'read_only',
    ]);
    const team = await ok(s.client.get<StudioTeamDto>(`${s.base}/team`));
    const row = team.members.find((m) => m.role === 'member')!;
    expect((await remove(s, `${s.base}/team/members/${row.id}`)).status).toBe(200);
  });
});

describe('an organiser and a wedding parting ways', () => {
  async function linked() {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const owner = await person(t, 'bride');
    await join(t, s, weddingTeam(weddingId), owner, { kind: 'couple' });
    return { s, owner, weddingId, path: `/weddings/${weddingId}/studio` };
  }

  it('links a studio the couple invited once a member accepts', async () => {
    const s = await studio(t);
    const owner = await pair();
    await ok(invite(owner, owner.weddingId, { kind: 'studio_link', email: s.email }), 201);
    const token = await mailedToken(t, s.email);
    await ok(accept(s, token));
    expect((await teamOf(owner, owner.weddingId)).studio?.id).toBe(s.studioId);
    expect((await s.client.get(`/weddings/${owner.weddingId}`)).status).toBe(200);
    expect(
      outcome(
        await invite(owner, owner.weddingId, { kind: 'studio_link', email: 'b@example.test' }),
      ),
    ).toEqual([409, 'conflict']);
  });

  it('asks an account without a studio to create one, and respects the quota', async () => {
    const owner = await pair();
    const stranger = await person(t, 'nostudio');
    await ok(invite(owner, owner.weddingId, { kind: 'studio_link', email: stranger.email }), 201);
    const reply = await accept(stranger, await mailedToken(t, stranger.email));
    expect([outcome(reply), reason(reply)]).toEqual([[409, 'conflict'], 'studio_required']);

    const full = await studio(t, 'studio_start');
    for (let i = 0; i < 10; i += 1) await studioWedding(full);
    await ok(invite(owner, owner.weddingId, { kind: 'studio_link', email: full.email }), 201);
    expect(outcome(await accept(full, await mailedToken(t, full.email)))).toEqual([
      403,
      'plan_limit_reached',
    ]);
  });

  it('tells what it costs, then cuts the studio off and keeps the data', async () => {
    const { s, owner, weddingId, path } = await linked();
    const base = `/weddings/${weddingId}`;
    const theirs = await person(t, 'studiohelp');
    const mine = await person(t, 'myhelp');
    await join(t, s, weddingTeam(weddingId), theirs, { kind: 'helper', sections: ['guests'] });
    await join(t, owner, weddingTeam(weddingId), mine, { kind: 'helper', sections: ['guests'] });
    await ok(invite(s, weddingId, { kind: 'helper', email: 'pending@example.test' }), 201);
    const household = await ok(
      s.client.post<{ id: string }>(`${base}/households`, {
        name: 'Ковалі',
        guests: [{ firstName: 'Ірина' }],
      }),
      201,
    );

    const asked = await remove(owner, path);
    expect(outcome(asked)).toEqual([409, 'confirmation_required']);
    const { details } = (asked.body as { error: { details: UnlinkConsequencesDto } }).error;
    expect(details).toMatchObject({
      studio: { id: s.studioId },
      fullAccess: { keeps: 'grace', until: '2030-07-15' },
      brandRemoved: true,
      revokedInvites: 1,
    });
    expect(details.removedHelpers).toHaveLength(1);
    expect((await s.client.get(base)).status).toBe(200);

    await ok(remove(owner, `${path}?confirm=true`));
    expect((await s.client.get(base)).status).toBe(404);
    expect((await theirs.client.get(base)).status).toBe(404);
    expect((await mine.client.get(base)).status).toBe(200);
    const after = await ok(owner.client.get<{ plan: object; brand: object; studio: null }>(base));
    expect(after).toMatchObject({
      plan: { key: 'couple_full', source: 'unlink_grace' },
      brand: { source: 'neutral' },
      studio: null,
    });
    await ok(owner.client.get(`${base}/households/${household.id}`));
    expect((await remove(owner, `${path}?confirm=true`)).status).toBe(404);
  });

  it('removes a helper by who let them in last', async () => {
    const { s, owner, weddingId, path } = await linked();
    const helper = await person(t, 'twice');
    const body = { kind: 'helper', sections: [] };
    await join(t, owner, weddingTeam(weddingId), helper, body);
    const member = await memberOf(owner, weddingId, helper.email);
    await remove(owner, `/weddings/${weddingId}/team/members/${member.id}`);
    await ok(invite(s, weddingId, { ...body, email: helper.email }), 201);
    await ok(accept(helper, await mailedToken(t, helper.email, 2)));
    await ok(remove(owner, `${path}?confirm=true`));
    expect((await helper.client.get(`/weddings/${weddingId}`)).status).toBe(404);
  });

  it('may be ended by the studio owner, not by a member or a helper', async () => {
    const { s, owner, weddingId, path } = await linked();
    const member = await person(t, 'staff');
    await join(t, s, `${s.base}/team/invites`, member);
    const helper = await person(t, 'aide');
    await join(t, owner, weddingTeam(weddingId), helper, { kind: 'helper', sections: [] });
    for (const who of [member, helper]) {
      expect(outcome(await remove(who, `${path}?confirm=true`))).toEqual([403, 'forbidden']);
    }
    await ok(remove(s, `${path}?confirm=true`));
    expect((await s.client.get(`/weddings/${weddingId}`)).status).toBe(404);
  });

  it('works after the subscription ends', async () => {
    const { s, owner, path } = await linked();
    await lapse(t, s.studioId);
    await ok(remove(owner, `${path}?confirm=true`));
    await subscribe(t, s.studioId);
  });

  it('keeps a wedding without a couple in the studio', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const reply = await remove(s, `/weddings/${weddingId}/studio?confirm=true`);
    expect([outcome(reply), reason(reply)]).toEqual([[409, 'conflict'], 'no_couple']);
  });
});

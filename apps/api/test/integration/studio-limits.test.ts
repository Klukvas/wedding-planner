/** Who may bring whom into a wedding, and what a studio keeps after an unlink or a downgrade. */
import type { StudioDashboardDto, StudioDto } from '@wp/core/contracts/studio';
import type {
  InviteDto,
  InvitedHelperDto,
  RemovedStudioMemberDto,
  StudioTeamDto,
  UnlinkConsequencesDto,
  WeddingTeamDto,
} from '@wp/core/contracts/team';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileMail } from '../../src/providers/mail/file.js';
import { nextIp, ok, openLink, tokenOf } from './fixtures.js';
import { errorCode, startTestApp, weddingInput, type Reply, type TestApp } from './harness.js';
import {
  accept,
  join,
  mailedToken,
  person,
  studio,
  studioWedding,
  subscribe,
  weddingTeam,
  type Person,
  type Studio,
} from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const HOUR = 3_600_000;
const day = (offset: number) => new Date(Date.now() + offset * 24 * HOUR);
const outcome = (reply: Reply) => [reply.status, errorCode(reply)];
const details = <T>(reply: Reply) => (reply.body as { error: { details: T } }).error.details;

const teamOf = (who: Person, weddingId: string) =>
  ok(who.client.get<WeddingTeamDto>(`/weddings/${weddingId}/team`));
const invite = (who: Person, weddingId: string, body: object) =>
  who.client.post<InviteDto>(weddingTeam(weddingId), body);
const remove = (who: Person, path: string) => who.client.request('DELETE', path);
const unlink = (who: Person, weddingId: string, query = 'confirm=true') =>
  remove(who, `/weddings/${weddingId}/studio?${query}`);
const studioTeam = (s: Studio) => `${s.base}/team/invites`;

async function staff(s: Studio, name = 'staff'): Promise<Person> {
  const who = await person(t, name);
  await join(t, s, studioTeam(s), who);
  return who;
}

/** A studio wedding with a couple the studio owner invited, so nothing is on hold. */
async function linked(s?: Studio) {
  const studioOf = s ?? (await studio(t));
  const weddingId = await studioWedding(studioOf);
  const owner = await person(t, 'bride');
  await join(t, studioOf, weddingTeam(weddingId), owner, { kind: 'couple' });
  return { s: studioOf, owner, weddingId };
}

const sectionsOf = async (who: Person, weddingId: string, email: string) =>
  (await teamOf(who, weddingId)).members.find((m) => m.email === email)!;

/**
 * Runs `change` while a request that already passed the access guard waits for the wedding lock.
 */
async function whileWaiting<T>(
  weddingId: string,
  request: () => Promise<T>,
  change: () => Promise<unknown>,
): Promise<T> {
  let pending: Promise<T> | undefined;
  await t.db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Wedding" WHERE "id" = ${weddingId} FOR UPDATE`;
      pending = request();
      for (let tries = 0; ; tries += 1) {
        const [waiting] = await t.db.$queryRaw<{ count: number }[]>`
          SELECT count(*)::int AS "count" FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (waiting!.count > 0) break;
        if (tries > 200) throw new Error('The request never reached the lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await change();
    },
    { timeout: 10_000 },
  );
  return pending!;
}

describe('partner invitations of a studio', () => {
  it('die once the first partner joins, so a stranger cannot take the second place', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const bride = await person(t, 'bride');
    const stranger = await person(t, 'typo');
    await ok(invite(s, weddingId, { kind: 'couple', email: stranger.email }), 201);
    const strayToken = await mailedToken(t, stranger.email);
    await join(t, s, weddingTeam(weddingId), bride, { kind: 'couple' });

    const late = await accept(stranger, strayToken);
    expect([outcome(late), details(late)]).toEqual([[410, 'token_invalid'], { reason: 'revoked' }]);
    // Refused at accept too, should such an invitation ever be left open.
    await t.db.teamInvite.updateMany({
      where: { weddingId, email: stranger.email },
      data: { revokedAt: null },
    });
    expect(outcome(await accept(stranger, strayToken))).toEqual([410, 'token_invalid']);
    expect(await t.db.weddingMember.count({ where: { weddingId } })).toBe(1);
    await t.db.teamInvite.updateMany({
      where: { weddingId, email: stranger.email },
      data: { revokedAt: new Date() },
    });

    const groom = await person(t, 'groom');
    await join(t, bride, weddingTeam(weddingId), groom, { kind: 'couple' });
    expect((await teamOf(bride, weddingId)).members).toHaveLength(2);
  });
});

describe('an invitation sent while the sender is being removed', () => {
  it('is refused to a partner who just lost the wedding', async () => {
    const { owner, weddingId } = await linked();
    const partner = await person(t, 'partner');
    await join(t, owner, weddingTeam(weddingId), partner, { kind: 'couple' });
    const reply = await whileWaiting(
      weddingId,
      () => invite(partner, weddingId, { kind: 'helper', email: 'late@example.test' }),
      () => t.db.weddingMember.deleteMany({ where: { weddingId, userId: partner.userId } }),
    );
    expect(outcome(reply)).toEqual([404, 'not_found']);
    expect(await t.db.teamInvite.count({ where: { email: 'late@example.test' } })).toBe(0);
  });

  it('is refused to a studio member who just left the team', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const member = await staff(s);
    const reply = await whileWaiting(
      weddingId,
      () => invite(member, weddingId, { kind: 'couple', email: 'gone@example.test' }),
      () => t.db.studioMember.deleteMany({ where: { userId: member.userId } }),
    );
    expect(outcome(reply)).toEqual([404, 'not_found']);
    expect(await t.db.teamInvite.count({ where: { email: 'gone@example.test' } })).toBe(0);
  });
});

describe("a studio and the couple's helpers", () => {
  it('may only send the invitation again as it is', async () => {
    const { s, owner, weddingId } = await linked();
    const email = 'aunt@example.test';
    const body = { kind: 'helper', email, sections: ['guests'] };
    const sent = await ok(invite(owner, weddingId, body), 201);
    const row = () => t.db.teamInvite.findUniqueOrThrow({ where: { id: sent.id } });
    const before = await row();

    for (const changed of [
      { ...body, sections: ['guests', 'dietary'] },
      { ...body, sections: [] },
    ]) {
      expect(outcome(await invite(s, weddingId, changed))).toEqual([403, 'forbidden']);
    }
    await ok(s.client.post(`${weddingTeam(weddingId)}/${sent.id}/resend`));
    await ok(invite(s, weddingId, body), 201);
    expect(await row()).toMatchObject({
      sections: ['guests'],
      studioId: null,
      invitedByUserId: before.invitedByUserId,
    });
  });

  it('cannot change their sections, only those of helpers it invited', async () => {
    const { s, owner, weddingId } = await linked();
    const mine = await person(t, 'mine');
    const theirs = await person(t, 'theirs');
    const body = { kind: 'helper', sections: ['guests'] };
    await join(t, owner, weddingTeam(weddingId), mine, body);
    await join(t, s, weddingTeam(weddingId), theirs, body);
    const own = await sectionsOf(s, weddingId, mine.email);
    const granted = await sectionsOf(s, weddingId, theirs.email);
    expect([own.editable, granted.editable]).toEqual([false, true]);
    expect((await sectionsOf(owner, weddingId, mine.email)).editable).toBe(true);

    const patch = (who: Person, id: string) =>
      who.client.patch(`/weddings/${weddingId}/team/members/${id}`, {
        sections: ['guests', 'dietary'],
      });
    expect(outcome(await patch(s, own.id))).toEqual([403, 'forbidden']);
    await ok(patch(s, granted.id));
    await ok(unlink(owner, weddingId));
    expect((await theirs.client.get(`/weddings/${weddingId}`)).status).toBe(404);
    expect((await sectionsOf(owner, weddingId, mine.email)).sections).toEqual(['guests']);
  });
});

describe('weddings unlinked while the couple keeps the Full plan', () => {
  it('still count towards the quota of the studio', async () => {
    const s = await studio(t, 'studio_start');
    const { owner, weddingId } = await linked(s);
    for (let i = 0; i < 9; i += 1) await studioWedding(s);
    await ok(unlink(owner, weddingId));

    const more = () => s.client.post(`${s.base}/weddings`, weddingInput);
    expect(outcome(await more())).toEqual([403, 'plan_limit_reached']);
    const info = await ok(s.client.get<StudioDto>(s.base));
    expect(info.usage).toMatchObject({ activeWeddings: 10, graceWeddings: 1 });

    // Coming back to the same studio takes no second place.
    await ok(invite(owner, weddingId, { kind: 'studio_link', email: s.email }), 201);
    await ok(accept(s, await mailedToken(t, s.email)));
    expect((await ok(s.client.get<StudioDto>(s.base))).usage).toMatchObject({
      activeWeddings: 10,
      graceWeddings: 0,
    });
    await ok(unlink(owner, weddingId));

    // The grace over, the place is free.
    await t.db.wedding.update({ where: { id: weddingId }, data: { date: day(-60) } });
    expect((await more()).status).toBe(201);
  });

  it('remember the date at unlink, which caps the grace', async () => {
    const { owner, weddingId } = await linked();
    const asked = await unlink(owner, weddingId, '');
    expect(details<UnlinkConsequencesDto>(asked).fullAccess.until).toBe('2030-07-15');
    await ok(unlink(owner, weddingId));
    const link = await t.db.weddingStudioLink.findFirstOrThrow({ where: { weddingId } });
    expect(link.dateAtUnlink?.toISOString().slice(0, 10)).toBe(weddingInput.date);

    const plan = async () =>
      (await ok(owner.client.get<{ plan: { key: string } }>(`/weddings/${weddingId}`))).plan.key;
    expect(await plan()).toBe('couple_full');
    // As if the wedding had been moved years past the date it had when the studio left.
    await t.db.weddingStudioLink.update({
      where: { id: link.id },
      data: { dateAtUnlink: day(-500) },
    });
    expect(await plan()).toBe('couple_free');
  });
});

describe('a couple invited by a studio member', () => {
  async function noticesTo(s: Studio, about: string): Promise<number> {
    const mail = await readFileMail(t.mailDir, s.email);
    return mail.filter((m) => m.text.includes(about)).length;
  }

  it('is reported to the studio owner and cannot unlink for three days', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const member = await staff(s);
    const planted = await person(t, 'planted');
    await join(t, member, weddingTeam(weddingId), planted, { kind: 'couple' });
    await t.mailTo(s.email, 2);
    await expect.poll(() => noticesTo(s, planted.email)).toBe(1);

    const team = await teamOf(planted, weddingId);
    expect(team.can.unlinkStudio).toBe(false);
    expect(Date.parse(team.unlinkHeldUntil!) - Date.now()).toBeGreaterThan(71 * HOUR);
    for (const query of ['', 'confirm=true']) {
      expect(outcome(await unlink(planted, weddingId, query))).toEqual([409, 'unlink_on_hold']);
    }
    // A partner brought in by that account does not get around it.
    const second = await person(t, 'second');
    await join(t, planted, weddingTeam(weddingId), second, { kind: 'couple' });
    expect(outcome(await unlink(second, weddingId))).toEqual([409, 'unlink_on_hold']);

    await t.db.teamInvite.updateMany({
      where: { weddingId, email: planted.email },
      data: { acceptedAt: new Date(Date.now() - 73 * HOUR) },
    });
    await ok(unlink(planted, weddingId));
  });

  it("is not the case for the owner's own invitation", async () => {
    const { s, owner, weddingId } = await linked();
    expect(await noticesTo(s, owner.email)).toBe(0);
    expect((await teamOf(owner, weddingId)).unlinkHeldUntil).toBeNull();
    await ok(unlink(owner, weddingId));
  });

  it('does not hold back the studio owner', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const member = await staff(s);
    const couple = await person(t, 'held');
    await join(t, member, weddingTeam(weddingId), couple, { kind: 'couple' });
    await ok(unlink(s, weddingId));
  });
});

describe('removing a studio member', () => {
  it('lists the helpers they brought in and revokes them on request', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const body = { kind: 'helper', sections: ['guests'] };
    const results: [Person, boolean][] = [];
    for (const revokeHelpers of [false, true]) {
      const member = await staff(s);
      const helper = await person(t, 'brought');
      await join(t, member, weddingTeam(weddingId), helper, body);
      const team = await ok(s.client.get<StudioTeamDto>(`${s.base}/team`));
      const row = team.members.find((m) => m.email === member.email)!;
      const path = `${s.base}/team/members/${row.id}`;
      const { helpers } = await ok(
        s.client.get<{ helpers: InvitedHelperDto[] }>(`${path}/helpers`),
      );
      expect(helpers).toMatchObject([{ weddingId, email: helper.email, sections: ['guests'] }]);

      const removed = await ok(
        remove(s, `${path}?revokeHelpers=${revokeHelpers}`) as Promise<
          Reply<RemovedStudioMemberDto>
        >,
      );
      expect(removed).toMatchObject({ revoked: revokeHelpers, invitedHelpers: helpers });
      results.push([helper, revokeHelpers]);
    }
    for (const [helper, revoked] of results) {
      const reply = await helper.client.get(`/weddings/${weddingId}`);
      expect(reply.status).toBe(revoked ? 404 : 200);
    }
  });
});

describe('a studio above its plan after a downgrade', () => {
  it('reads the weddings linked last, which the couple still runs', async () => {
    const s = await studio(t, 'studio_pro');
    const first = await studioWedding(s);
    for (let i = 0; i < 9; i += 1) await studioWedding(s);
    const { owner, weddingId: last } = await linked(s);
    await subscribe(t, s.studioId, 'studio_start');

    const change = (who: Person, weddingId: string) =>
      who.client.patch(`/weddings/${weddingId}/settings`, { city: 'Одеса' });
    expect((await change(s, first)).status).toBe(200);
    expect(outcome(await change(s, last))).toEqual([403, 'read_only']);
    expect((await s.client.get(`/weddings/${last}`)).status).toBe(200);
    expect((await change(owner, last)).status).toBe(200);

    const list = await ok(s.client.get<StudioDashboardDto>(`${s.base}/weddings?pageSize=50`));
    expect(list.items.filter((w) => w.overPlanLimit).map((w) => w.id)).toEqual([last]);
    expect(list.items.find((w) => w.id === last)!.status).toBe('read_only');
  });

  it('keeps the newest members to reading, never the owner', async () => {
    const s = await studio(t);
    const weddingId = await studioWedding(s);
    const older = [await staff(s), await staff(s)];
    const newest = await staff(s);
    await subscribe(t, s.studioId, 'studio_pro');

    const change = (who: Person) =>
      who.client.patch(`/weddings/${weddingId}/settings`, { city: 'Одеса' });
    for (const who of [s, ...older]) expect((await change(who)).status).toBe(200);
    expect(outcome(await change(newest))).toEqual([403, 'read_only']);
    expect(outcome(await newest.client.post(`${s.base}/weddings`, weddingInput))).toEqual([
      403,
      'read_only',
    ]);
    expect((await newest.client.get(`/weddings/${weddingId}`)).status).toBe(200);
    expect((await ok(newest.client.get<StudioDto>(s.base))).readOnly).toBe(true);
    const team = await ok(s.client.get<StudioTeamDto>(`${s.base}/team`));
    expect(team.members.filter((m) => m.readOnly).map((m) => m.email)).toEqual([newest.email]);

    // Nor can they take on a new wedding for the studio.
    const couple = await person(t, 'asking');
    const { id } = await ok(couple.client.post<{ id: string }>('/weddings', weddingInput), 201);
    await ok(invite(couple, id, { kind: 'studio_link', email: newest.email }), 201);
    const token = await mailedToken(t, newest.email, 2);
    expect(outcome(await accept(newest, token))).toEqual([403, 'read_only']);
  });
});

describe('guest links the studio could copy', () => {
  async function withLink() {
    const found = await linked();
    const base = `/weddings/${found.weddingId}`;
    const household = await ok(
      found.s.client.post<{ id: string }>(`${base}/households`, {
        name: 'Гості',
        guests: [{ firstName: 'Марко' }],
      }),
      201,
    );
    const link = (who: Person) =>
      ok(who.client.post<{ url: string }>(`${base}/households/${household.id}/invite-link`));
    return { ...found, link, copied: (await link(found.s)).url };
  }
  const opens = (url: string) =>
    t.client({ ip: nextIp() }).post('/public/guest-sessions', { token: tokenOf(url) });

  it('keep working after the unlink, which says so', async () => {
    const { s, owner, weddingId, copied } = await withLink();
    const asked = async (who: Person) =>
      details<UnlinkConsequencesDto>(await unlink(who, weddingId, '')).guestLinks;
    expect(await asked(owner)).toEqual({ active: 1, canReissue: true, reissued: 0 });
    expect(await asked(s)).toEqual({ active: 1, canReissue: false, reissued: 0 });
    await ok(unlink(owner, weddingId));
    await openLink(t, copied);
  });

  it('are replaced when the couple asks, which the studio cannot do', async () => {
    const { s, owner, weddingId, link, copied } = await withLink();
    expect(outcome(await unlink(s, weddingId, 'confirm=true&reissueLinks=true'))).toEqual([
      403,
      'forbidden',
    ]);
    const done = await ok(
      unlink(owner, weddingId, 'confirm=true&reissueLinks=true') as Promise<
        Reply<UnlinkConsequencesDto>
      >,
    );
    expect(done.guestLinks.reissued).toBe(1);
    expect(outcome(await opens(copied))).toEqual([410, 'link_revoked']);
    const fresh = (await link(owner)).url;
    expect(fresh).not.toBe(copied);
    await openLink(t, fresh);
  });
});

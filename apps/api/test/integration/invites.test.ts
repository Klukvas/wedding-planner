import { inviteLinkSchema, sendListSchema } from '@wp/core/contracts/invites';
import { publicWeddingSchema } from '@wp/core/contracts/rsvp';
import { guestCookie, guestCsrfCookie } from '@wp/core/http';
import { hashToken, LINK_TOKEN_PATTERN } from '@wp/core/tokens';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addHousehold,
  couple,
  linkOf,
  nextIp,
  ok,
  openLink,
  tokenOf,
  type Fixture,
} from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
let other: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'links@example.test');
  other = await couple(t, 'other@example.test');
});
afterAll(() => t.close());

const household = (name: string, target = f) =>
  addHousehold(target, { guests: [{ firstName: name, lastName: 'Коваль' }] });

const exchange = (token: string, ip = nextIp()) =>
  t.client({ ip }).post('/public/guest-sessions', { token });

describe('link tokens', () => {
  it('stores only the hash and hands the same link out again', async () => {
    const { id } = await household('Анна');
    const url = await linkOf(f, id);
    const token = tokenOf(url);
    expect(url).toBe(`${t.config.webOrigin}/i/${token}`);
    expect(token).toMatch(LINK_TOKEN_PATTERN);
    expect(await linkOf(f, id)).toBe(url);

    const rows = await t.db.inviteToken.findMany({ where: { householdId: id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(rows)).not.toContain(token);
    const logs = JSON.stringify(await t.db.activityLog.findMany());
    expect(logs).not.toContain(token);
  });

  it('exchanges the token for httpOnly guest cookies of that wedding', async () => {
    const { id } = await household('Борис');
    const reply = await exchange(tokenOf(await linkOf(f, id)));
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ publicId: f.publicId, locale: 'uk' });
    const cookies = reply.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith(`${guestCookie(f.publicId)}=`))!;
    const csrf = cookies.find((c) => c.startsWith(`${guestCsrfCookie(f.publicId)}=`))!;
    expect(session).toContain('HttpOnly');
    expect(session).toContain('SameSite=Lax');
    expect(csrf).not.toContain('HttpOnly');
    const stored = await t.db.guestSession.findMany();
    expect(JSON.stringify(stored)).not.toContain(session.split(/[=;]/)[1]);
  });

  it('kills the link and its open sessions on revoke, without personal data', async () => {
    const { id } = await household('Віра');
    const url = await linkOf(f, id);
    const guest = await openLink(t, url);
    const link = await ok(f.client.request('DELETE', `${f.base}/households/${id}/invite-link`));
    expect(inviteLinkSchema.parse(link)).toMatchObject({ status: 'revoked', url: null });

    for (const reply of [
      await guest.client.get(`/guest/${f.publicId}`),
      await exchange(tokenOf(url)),
    ]) {
      expect([reply.status, errorCode(reply)]).toEqual([410, 'link_revoked']);
      expect(JSON.stringify(reply.body)).not.toContain('Віра');
    }
  });

  it('gives a new link on reissue and recognises the old one as revoked', async () => {
    const { id } = await household('Галя');
    const first = await linkOf(f, id);
    const session = await openLink(t, first);
    const reissued = await ok(
      f.client.post<{ url: string }>(`${f.base}/households/${id}/invite-link/reissue`),
    );
    expect(reissued.url).not.toBe(first);
    expect(errorCode(await exchange(tokenOf(first)))).toBe('link_revoked');
    expect(errorCode(await session.client.get(`/guest/${f.publicId}`))).toBe('link_revoked');
    expect((await openLink(t, reissued.url)).publicId).toBe(f.publicId);
  });

  it('throttles guessing but not guests behind one address', async () => {
    const { id } = await household('Гнат');
    const token = tokenOf(await linkOf(f, id));
    const venue = '203.0.113.40';
    for (let i = 0; i < 40; i += 1) expect((await exchange(token, venue)).status).toBe(200);

    const attacker = '203.0.113.41';
    const guesses = [];
    for (let i = 0; i < 30; i += 1) {
      guesses.push(errorCode(await exchange(`${'a'.repeat(20)}${10 + i}`, attacker)));
    }
    expect(new Set(guesses)).toEqual(new Set(['token_invalid']));
    const blocked = await exchange(token, attacker);
    expect([blocked.status, errorCode(blocked)]).toEqual([429, 'rate_limited']);
  });

  it('keeps one wedding cookie out of another', async () => {
    const mine = await openLink(t, await linkOf(f, (await household('Дана')).id));
    const theirs = await household('Єва', other);
    await linkOf(other, theirs.id);

    expect((await mine.client.get(`/guest/${other.publicId}`)).status).toBe(401);
    // Even renamed to the other wedding's cookie, the session belongs to its own.
    const stolen = t.client();
    stolen.cookies.set(
      guestCookie(other.publicId),
      mine.client.cookies.get(guestCookie(f.publicId))!,
    );
    expect((await stolen.get(`/guest/${other.publicId}`)).status).toBe(401);
    expect((await t.client().get(`/guest/${f.publicId}`)).status).toBe(401);
  });

  it('serves only wedding-wide facts to link previews', async () => {
    const reply = await ok(t.client().get(`/public/weddings/${f.publicId}`));
    expect(publicWeddingSchema.parse(reply).partner1Name).toBe('Олена');
  });
});

describe('sending', () => {
  it('records a channel, the send date and the opened state', async () => {
    const { id } = await household('Зоя');
    const marked = inviteLinkSchema.parse(
      await ok(f.client.post(`${f.base}/households/${id}/deliveries`, { channel: 'telegram' })),
    );
    expect(marked).toMatchObject({ status: 'active', lastChannel: 'telegram' });
    expect(marked.sentAt).not.toBeNull();
    expect(marked.firstOpenedAt).toBeNull();

    const guest = await openLink(t, marked.url!);
    const view = await guest.view();
    // Exchanging the token alone does not count: link previews do that too.
    expect((await t.db.household.findUniqueOrThrow({ where: { id } })).firstOpenedAt).toBeNull();
    await ok(
      guest.client.post(`/guest/${f.publicId}/opened`, {
        householdPublicId: view.householdPublicId,
      }),
      204,
    );
    const status = inviteLinkSchema.parse(
      await ok(f.client.get(`${f.base}/households/${id}/invite-link`)),
    );
    expect(status.firstOpenedAt).not.toBeNull();

    const mine = await ok(guest.client.get<{ url: string }>(`/guest/${f.publicId}/personal-link`));
    expect(mine.url).toBe(marked.url);
  });

  it('issues the missing links at once and leaves revoked ones alone', async () => {
    const fresh = await household('Інна');
    await ok(f.client.post(`${f.base}/invite-links`));
    const again = await ok(f.client.post<{ issued: number }>(`${f.base}/invite-links`));
    expect(again.issued).toBe(0);
    const list = sendListSchema.parse(await ok(f.client.get(`${f.base}/invite-links`)));
    expect(list.households.find((h) => h.householdId === fresh.id)!.url).not.toBeNull();
    expect(list.households.filter((h) => h.status === 'revoked')).not.toHaveLength(0);
    expect(list.households.filter((h) => h.status === 'none')).toEqual([]);
  });

  it('does not reach a household of another wedding', async () => {
    const theirs = await household('Юля', other);
    const reply = await f.client.post(`${f.base}/households/${theirs.id}/invite-link`);
    expect([reply.status, errorCode(reply)]).toEqual([404, 'not_found']);
  });
});

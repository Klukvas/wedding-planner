import type { SessionDto } from '@wp/core/contracts/auth';
import { EXPECTED_USER_HEADER } from '@wp/core/http';
import { hashToken } from '@wp/core/tokens';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const password = 'correct-horse-battery';
const linkToken = (text: string) => /[?&]token=([A-Za-z0-9_-]+)/.exec(text)![1]!;

describe('register and sessions', () => {
  it('creates a user with a hashed password and an httpOnly session', async () => {
    const client = t.client();
    const reply = await client.post<{ user: { email: string; emailVerified: boolean } }>(
      '/auth/register',
      { email: 'Olena@Example.test ', password, name: 'Олена', locale: 'uk' },
    );
    expect(reply.status).toBe(201);
    expect(reply.body.user).toMatchObject({ email: 'olena@example.test', emailVerified: false });
    const cookies = reply.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith('wp_session='))!;
    expect(session).toContain('HttpOnly');
    expect(session).toContain('SameSite=Lax');
    expect(cookies.find((c) => c.startsWith('wp_csrf='))).not.toContain('HttpOnly');

    const user = await t.db.user.findUniqueOrThrow({
      where: { email: 'olena@example.test' },
      include: { sessions: true },
    });
    expect(user.passwordHash).not.toContain(password);
    expect(user.sessions[0]!.tokenHash).toBe(hashToken(client.cookies.get('wp_session')!));
    expect((await client.get('/auth/me')).status).toBe(200);
  });

  it('refuses a second account for the same address and invalid input', async () => {
    const again = await t.client().post('/auth/register', {
      email: 'olena@example.test',
      password,
      name: 'Other',
      locale: 'uk',
    });
    expect([again.status, errorCode(again)]).toEqual([409, 'email_taken']);
    const short = await t.client().post('/auth/register', {
      email: 'x@example.test',
      password: 'short',
      name: '',
      locale: 'de',
    });
    expect([short.status, errorCode(short)]).toEqual([400, 'validation_failed']);
  });

  it('ends the session on logout and accepts only the right password', async () => {
    const client = t.client();
    await client.register('bob@example.test');
    const cookie = client.cookies.get('wp_session')!;
    expect((await client.post('/auth/logout')).status).toBe(204);
    client.cookies.set('wp_session', cookie);
    expect((await client.get('/auth/me')).status).toBe(401);

    const wrong = await t
      .client()
      .post('/auth/login', { email: 'bob@example.test', password: 'nope-nope-nope' });
    const unknown = await t
      .client()
      .post('/auth/login', { email: 'nobody@example.test', password });
    expect([wrong.status, errorCode(wrong)]).toEqual([401, 'invalid_credentials']);
    expect([unknown.status, errorCode(unknown)]).toEqual([401, 'invalid_credentials']);
    const right = await t.client().post('/auth/login', { email: 'bob@example.test', password });
    expect(right.status).toBe(200);
  });

  it('does not renew a different account’s session before refusing the request', async () => {
    const client = t.client();
    const userId = await client.register('refresh@example.test');
    const where = { userId };
    await t.db.session.updateMany({ where, data: { lastSeenAt: new Date(0) } });
    const before = await t.db.session.findFirstOrThrow({ where });
    for (const expected of ['another-user', '']) {
      const reply = await client.request('GET', '/auth/me', undefined, {
        [EXPECTED_USER_HEADER]: expected,
      });
      expect(reply.status).toBe(401);
      expect(reply.body).toEqual({
        error: {
          code: 'unauthenticated',
          message: 'unauthenticated',
          details: { reason: 'wrong_account' },
        },
      });
      expect(reply.headers.getSetCookie()).toEqual([]);
      expect(await t.db.session.findFirstOrThrow({ where })).toEqual(before);
    }
    const renewed = await client.get('/auth/me');
    expect(renewed.status).toBe(200);
    expect(renewed.headers.getSetCookie()).toHaveLength(2);
  });

  it('rejects an expired session', async () => {
    const client = t.client();
    const userId = await client.register('expired@example.test');
    await t.db.session.updateMany({ where: { userId }, data: { expiresAt: new Date(0) } });
    expect((await client.get('/auth/me')).status).toBe(401);
  });

  it('changes the locale', async () => {
    const client = t.client();
    await client.register('pl@example.test');
    const reply = await client.patch<{ user: { locale: string } }>('/auth/me', { locale: 'pl' });
    expect(reply.body.user.locale).toBe('pl');
  });
});

describe('e-mail links', () => {
  it('verifies the address once', async () => {
    const client = t.client();
    await client.register('verify@example.test');
    const [mail] = await t.mailTo('verify@example.test');
    expect(mail!.subject).toContain(t.config.brand.name);
    const token = linkToken(mail!.text);
    expect((await t.client().post('/auth/verify', { token })).status).toBe(204);
    expect(errorCode(await t.client().post('/auth/verify', { token }))).toBe('token_invalid');
    const me = await client.get<{ user: { emailVerified: boolean } }>('/auth/me');
    expect(me.body.user.emailVerified).toBe(true);
  });

  it('resets the password, ends all sessions and works once', async () => {
    const client = t.client();
    await client.register('reset@example.test');
    await t.mailTo('reset@example.test');
    const forgot = await t.client().post('/auth/forgot', { email: 'reset@example.test' });
    expect(forgot.status).toBe(204);
    const mails = await t.mailTo('reset@example.test', 2);
    const token = linkToken(mails.find((m) => m.text.includes('/reset?'))!.text);

    const next = 'another-long-password';
    expect((await t.client().post('/auth/reset', { token, password: next })).status).toBe(204);
    expect((await client.get('/auth/me')).status).toBe(401);
    const login = (value: string) =>
      t.client().post('/auth/login', { email: 'reset@example.test', password: value });
    expect((await login(password)).status).toBe(401);
    expect((await login(next)).status).toBe(200);
    expect(errorCode(await t.client().post('/auth/reset', { token, password: next }))).toBe(
      'token_invalid',
    );
  });

  it('answers the same for an unknown address', async () => {
    const reply = await t.client().post('/auth/forgot', { email: 'ghost@example.test' });
    expect(reply.status).toBe(204);
  });
});

describe('account security', () => {
  const next = 'another-long-passphrase';
  const signIn = async (email: string, secret: string, userAgent = 'test') => {
    const client = t.client();
    const reply = await client.request<{ csrfToken?: string }>(
      'POST',
      '/auth/login',
      { email, password: secret },
      { 'user-agent': userAgent },
    );
    client.csrf = reply.body.csrfToken;
    return { client, status: reply.status };
  };
  const sessionsOf = async (client: ReturnType<TestApp['client']>) => {
    const reply = await client.get<{ sessions: SessionDto[] }>('/auth/sessions');
    expect(reply.status).toBe(200);
    return reply.body.sessions;
  };
  const iphone =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 ' +
    '(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

  it('changes the password only with the current one and signs out the rest', async () => {
    const email = 'change@example.test';
    const here = t.client();
    await here.register(email);
    const other = (await signIn(email, password)).client;
    await t.client().post('/auth/password/forgot', { email });

    const wrong = await here.post('/auth/password', {
      currentPassword: 'nope-nope-nope',
      newPassword: next,
    });
    expect([wrong.status, errorCode(wrong)]).toEqual([400, 'validation_failed']);
    expect((await other.get('/auth/me')).status).toBe(200);

    const done = await here.post('/auth/password', {
      currentPassword: password,
      newPassword: next,
    });
    expect(done.status).toBe(204);
    expect((await here.get('/auth/me')).status).toBe(200);
    expect((await other.get('/auth/me')).status).toBe(401);
    expect((await signIn(email, password)).status).toBe(401);
    expect((await signIn(email, next)).status).toBe(200);
    // A reset link mailed before the change cannot undo it.
    const open = await t.db.emailToken.count({
      where: { user: { email }, type: 'reset', usedAt: null },
    });
    expect(open).toBe(0);
  });

  it('lists sessions by device and revokes one or all others', async () => {
    const email = 'devices@example.test';
    const here = t.client();
    await here.register(email);
    const phone = (await signIn(email, password, iphone)).client;
    const spare = (await signIn(email, password)).client;

    const list = await sessionsOf(here);
    expect(list).toHaveLength(3);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    const onPhone = list.find((s) => s.device === 'Safari, iPhone')!;
    expect(onPhone.current).toBe(false);
    expect(Date.parse(onPhone.lastSeenAt)).toBeGreaterThan(Date.now() - 60_000);

    const stranger = t.client();
    await stranger.register('not-mine@example.test');
    const revoke = (client: ReturnType<TestApp['client']>, path = '') =>
      client.request('DELETE', `/auth/sessions${path}`);
    expect((await revoke(stranger, `/${onPhone.id}`)).status).toBe(404);
    expect((await revoke(here, `/${onPhone.id}`)).status).toBe(204);
    expect((await phone.get('/auth/me')).status).toBe(401);
    expect((await spare.get('/auth/me')).status).toBe(200);

    expect((await revoke(here)).status).toBe(204);
    expect((await spare.get('/auth/me')).status).toBe(401);
    expect(await sessionsOf(here)).toMatchObject([{ current: true }]);
  });
});

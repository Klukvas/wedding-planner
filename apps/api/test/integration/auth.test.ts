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
    expect(mail!.subject).toContain('Wedding Planner');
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

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const password = 'correct-horse-battery';

describe('origin and CSRF', () => {
  it.each([
    ['missing', null],
    ['foreign', 'https://evil.example'],
    ['null (no-referrer form post)', 'null'],
  ])('refuses a mutating request with a %s Origin', async (_name, origin) => {
    const reply = await t
      .client({ origin })
      .post('/auth/login', { email: 'a@example.test', password });
    expect([reply.status, errorCode(reply)]).toEqual([403, 'csrf_failed']);
  });

  it('needs the token of this very session for authenticated changes', async () => {
    const mine = t.client();
    await mine.register('mine@example.test');
    const other = t.client();
    await other.register('other@example.test');

    const token = mine.csrf;
    mine.csrf = undefined;
    expect(errorCode(await mine.patch('/auth/me', { name: 'X' }))).toBe('csrf_failed');
    mine.csrf = other.csrf;
    expect(errorCode(await mine.patch('/auth/me', { name: 'X' }))).toBe('csrf_failed');
    mine.csrf = token;
    expect((await mine.patch('/auth/me', { name: 'X' })).status).toBe(200);
    expect((await mine.get('/auth/me')).status).toBe(200);
  });

  it('sends security headers', async () => {
    const reply = await t.client().get('/health');
    expect(reply.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(reply.headers.get('x-content-type-options')).toBe('nosniff');
    expect(reply.headers.get('referrer-policy')).toBe('no-referrer');
    expect(reply.headers.get('x-powered-by')).toBeNull();
  });

  it('answers unknown routes and broken JSON with stable codes', async () => {
    const missing = await t.client().get('/nothing');
    expect([missing.status, errorCode(missing)]).toEqual([404, 'not_found']);
    const broken = await t.client().post('/auth/login', '{oops');
    expect([broken.status, errorCode(broken)]).toEqual([400, 'bad_request']);
  });
});

describe('rate limits', () => {
  const email = 'target@example.test';
  const login = (ip: string, value: string) =>
    t.client({ ip }).post('/auth/login', { email, password: value });

  beforeAll(async () => {
    await t.client({ ip: '198.51.100.1' }).register(email);
  });

  it('does not count successful logins against the failure limit', async () => {
    for (let i = 0; i < 15; i += 1) {
      expect((await login('198.51.100.10', password)).status).toBe(200);
    }
  });

  it('stops guessing after ten failures, even with the right password, per address', async () => {
    const statuses = [];
    for (let i = 0; i < 10; i += 1)
      statuses.push((await login('203.0.113.5', 'wrong-guess')).status);
    expect(statuses).toEqual(Array(10).fill(401));
    const blocked = await login('203.0.113.5', password);
    expect([blocked.status, errorCode(blocked)]).toEqual([429, 'rate_limited']);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await login('203.0.113.6', password)).status).toBe(200);
  });

  it('cannot be bypassed by parallel guesses', async () => {
    const replies = await Promise.all(
      Array.from({ length: 30 }, () => login('203.0.113.77', 'wrong-guess')),
    );
    expect(replies.filter((r) => r.status === 401)).toHaveLength(10);
    expect(replies.filter((r) => r.status === 429)).toHaveLength(20);
  });

  it('ignores a client address that does not carry the internal secret', async () => {
    const spoof = (n: number) =>
      t.client().request(
        'POST',
        '/auth/login',
        { email: 'spoof@example.test', password: 'wrong-guess' },
        {
          'x-wp-client-ip': `192.0.2.${n}`,
          'x-wp-internal': 'guess',
        },
      );
    let last = await spoof(0);
    for (let i = 1; i <= 10; i += 1) last = await spoof(i);
    expect(last.status).toBe(429);
  });
});

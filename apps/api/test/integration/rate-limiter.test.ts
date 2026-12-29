/** A refused call must not grow Redis: with a full Redis every limit refuses everyone. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RateLimiter, type RateRule } from '../../src/infra/rate-limiter.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let limiter: RateLimiter;
beforeAll(async () => {
  t = await startTestApp();
  limiter = t.app.get(RateLimiter);
});
afterAll(() => t.close());
beforeEach(() => t.redis.flushdb());

// Only the limiter's keys: the queues keep their own keys in the same Redis.
const limits = async () => (await t.redis.keys('rl:*')).length;

const refusal = (call: Promise<unknown>) =>
  call.then(
    () => {
      throw new Error('Not refused');
    },
    (error: { code: string; details: { retryAfter: number } }) => error,
  );

describe('the rules of one call', () => {
  const first: RateRule = { key: 'test:first', windowSeconds: 60, maxAttempts: 1 };

  it('counts every rule while none refuses', async () => {
    await limiter.attempt([first, { key: 'test:second', windowSeconds: 60, maxFailures: 5 }]);
    expect(await limits()).toBe(2);
  });

  it('creates no key for the later rules once the first refuses', async () => {
    await limiter.attempt([first]);
    for (let i = 0; i < 5; i += 1) {
      const error = await refusal(
        limiter.attempt([
          first,
          { key: `test:made-up-${i}`, windowSeconds: 60, maxFailures: 5 },
          { key: `test:other-${i}`, windowSeconds: 60, maxAttempts: 5 },
        ]),
      );
      expect(error.code).toBe('rate_limited');
    }
    expect(await limits()).toBe(1);
  });

  it('still reports the longest wait of every rule that refuses', async () => {
    const long: RateRule = { key: 'test:long', windowSeconds: 600, maxFailures: 1 };
    await limiter.attempt([first, long]);
    const error = await refusal(limiter.attempt([first, long]));
    expect(error.details.retryAfter).toBeGreaterThan(590);
    expect(await limits()).toBe(2);
  });

  it('lets a later rule refuse on its own, and gives back the earlier reservations', async () => {
    const loose: RateRule = { key: 'test:loose', windowSeconds: 60, maxFailures: 10 };
    const strict: RateRule = { key: 'test:strict', windowSeconds: 60, maxAttempts: 1 };
    await limiter.attempt([loose, strict]);
    expect((await refusal(limiter.attempt([loose, strict]))).code).toBe('rate_limited');
    const keys = await t.redis.keys('rl:*:f');
    expect(await t.redis.get(keys[0]!)).toBe('1');
  });
});

describe('sign-in from one address', () => {
  it('adds no key once the address is over its limit', async () => {
    const ip = '203.0.113.90';
    const guess = (i: number) =>
      t.client({ ip }).post('/auth/login', { email: `made-up-${i}@example.test`, password: 'x' });
    // The address may fail 50 times in 15 minutes.
    for (let i = 0; i < 50; i += 1) expect((await guess(i)).status).toBe(401);
    expect(errorCode(await guess(50))).toBe('rate_limited');
    const keys = await limits();
    for (let i = 51; i < 61; i += 1) {
      const reply = await guess(i);
      expect([reply.status, errorCode(reply)]).toEqual([429, 'rate_limited']);
    }
    expect(await limits()).toBe(keys);
  });
});

import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import { hashToken } from '@wp/core/tokens';
import type { Redis } from 'ioredis';
import { REDIS } from './tokens.js';

export interface RateRule {
  /** e.g. "login:ip:203.0.113.5"; hashed before it reaches Redis. */
  key: string;
  windowSeconds: number;
  /** Every call counts. Generous, so shared venue networks are not locked out. */
  maxAttempts?: number;
  /** Only calls that did not succeed count. Strict. */
  maxFailures?: number;
}

export interface Attempt {
  /** Releases the failure reservation. */
  succeed(): Promise<void>;
}

// Returns the new count and the remaining window in seconds.
const INCREMENT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('TTL', KEYS[1])}
`;

@Injectable()
export class RateLimiter {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  private async increment(key: string, window: number): Promise<[number, number]> {
    return (await this.redis.eval(INCREMENT, 1, key, window)) as [number, number];
  }

  /**
   * Counts the call before the work is done, so parallel guesses cannot all slip through.
   * Throws rate_limited. If Redis is unreachable the error propagates and the call fails.
   */
  async attempt(rules: readonly RateRule[]): Promise<Attempt> {
    const reserved: string[] = [];
    let retryAfter = 0;
    for (const rule of rules) {
      const base = `rl:${hashToken(rule.key).slice(0, 32)}`;
      if (rule.maxAttempts !== undefined) {
        const [count, ttl] = await this.increment(`${base}:a`, rule.windowSeconds);
        if (count > rule.maxAttempts) retryAfter = Math.max(retryAfter, ttl, 1);
      }
      if (rule.maxFailures !== undefined) {
        const [count, ttl] = await this.increment(`${base}:f`, rule.windowSeconds);
        reserved.push(`${base}:f`);
        if (count > rule.maxFailures) retryAfter = Math.max(retryAfter, ttl, 1);
      }
    }
    if (retryAfter > 0) {
      throw new AppError('rate_limited', 'Too many requests', { retryAfter });
    }
    return {
      succeed: async () => {
        for (const key of reserved) await this.redis.decr(key);
      },
    };
  }

  /** Like attempt() for callers that must not reveal the limit, e.g. "forgot password". */
  async tryConsume(rules: readonly RateRule[]): Promise<boolean> {
    try {
      await this.attempt(rules);
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === 'rate_limited') return false;
      throw error;
    }
  }
}

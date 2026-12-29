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

// Reads a counter without creating it, for rules after one that already refuses.
const PEEK = `
local n = redis.call('GET', KEYS[1])
if not n then return {0, 0} end
return {tonumber(n), redis.call('TTL', KEYS[1])}
`;

// A bare DECR on an expired key would leave a negative counter that never expires.
const DECREMENT = `
if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('DECR', KEYS[1]) end
`;

@Injectable()
export class RateLimiter {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Limits fail closed: without Redis the call is refused, as a temporary outage. */
  private async command<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch {
      throw new AppError('unavailable', 'Rate limiter is unavailable');
    }
  }

  private async increment(key: string, window: number): Promise<[number, number]> {
    const reply = await this.command(() => this.redis.eval(INCREMENT, 1, key, window));
    return reply as [number, number];
  }

  private async release(keys: readonly string[]): Promise<void> {
    for (const key of keys) await this.command(() => this.redis.eval(DECREMENT, 1, key));
  }

  private async peek(key: string): Promise<[number, number]> {
    const reply = await this.command(() => this.redis.eval(PEEK, 1, key));
    return reply as [number, number];
  }

  /**
   * Counts the call before the work is done, so parallel guesses cannot all slip through.
   * Rules are counted in order; once one refuses, the later ones are only read, so a refused
   * call adds no keys. Callers put the rule of the client address first.
   * Throws rate_limited, or unavailable when Redis cannot be reached.
   */
  async attempt(rules: readonly RateRule[]): Promise<Attempt> {
    const reserved: string[] = [];
    let retryAfter = 0;
    const check = async (key: string, max: number, window: number, reserve: boolean) => {
      if (retryAfter > 0) {
        // The call is refused anyway; this rule only adds to the wait it reports.
        const [count, ttl] = await this.peek(key);
        if (count >= max) retryAfter = Math.max(retryAfter, ttl, 1);
        return;
      }
      const [count, ttl] = await this.increment(key, window);
      if (reserve) reserved.push(key);
      if (count > max) retryAfter = Math.max(ttl, 1);
    };
    for (const rule of rules) {
      const base = `rl:${hashToken(rule.key).slice(0, 32)}`;
      if (rule.maxAttempts !== undefined) {
        await check(`${base}:a`, rule.maxAttempts, rule.windowSeconds, false);
      }
      if (rule.maxFailures !== undefined) {
        await check(`${base}:f`, rule.maxFailures, rule.windowSeconds, true);
      }
    }
    if (retryAfter > 0) {
      // A refused call guessed nothing, so it must not use up the other failure budgets.
      await this.release(reserved);
      throw new AppError('rate_limited', 'Too many requests', { retryAfter });
    }
    return {
      succeed: () => this.release(reserved),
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

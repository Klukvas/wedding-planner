/** A main Redis at its limit refuses the add of a job. The API says so with 503 and still logs it. */
import { Controller, Get } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Public } from '../../src/access/decorators.js';
import { Queues } from '../../src/infra/queues.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let queues: Queues;

@Controller('probe')
class EnqueueController {
  @Public()
  @Get('enqueue')
  async enqueue() {
    return { id: await queues.add('pdf', 'probe', {}) };
  }
}

let t: TestApp;
const lines: string[] = [];
beforeAll(async () => {
  t = await startTestApp({
    controllers: [EnqueueController],
    env: { LOG_LEVEL: 'error' },
    log: (line) => lines.push(line),
  });
  queues = t.app.get(Queues);
});
afterAll(() => t.close());

const setting = async (name: string) =>
  ((await t.redis.config('GET', name)) as [string, string])[1];

/** Runs with every write refused, as at maxmemory under noeviction, then gives the limit back. */
async function full<T>(run: () => Promise<T>): Promise<T> {
  const [memory, policy] = [await setting('maxmemory'), await setting('maxmemory-policy')];
  // Without noeviction a limit this small would empty the whole server instead.
  await t.redis.config('SET', 'maxmemory-policy', 'noeviction');
  await t.redis.config('SET', 'maxmemory', '1');
  try {
    return await run();
  } finally {
    await t.redis.config('SET', 'maxmemory', memory);
    await t.redis.config('SET', 'maxmemory-policy', policy);
  }
}

describe('a full main Redis', () => {
  it('answers a queue add with 503 unavailable and Retry-After, and logs it as an error', async () => {
    const reply = await full(() => t.client().get('/probe/enqueue'));
    expect([reply.status, errorCode(reply), reply.headers.get('retry-after')]).toEqual([
      503,
      'unavailable',
      '30',
    ]);
    const logged = lines
      .map((line) => JSON.parse(line) as { level: number; msg: string; err?: { message: string } })
      .filter((entry) => entry.msg === 'Unhandled error');
    expect(logged).toHaveLength(1);
    expect(logged[0]!.level).toBe(50);
    expect(logged[0]!.err?.message).toContain('OOM command not allowed');
  });
});

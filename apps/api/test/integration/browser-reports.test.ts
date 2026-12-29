import { Controller, Get } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { LIMITS } from '@wp/config/limits';
import { hashToken } from '@wp/core/tokens';
import type { AddressInfo } from 'node:net';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { Public } from '../../src/access/decorators.js';
import { createApp } from '../../src/bootstrap.js';
import { createLogger } from '../../src/common/logger.js';
import { REPORTER } from '../../src/infra/tokens.js';
import { BROWSER_REPORTS_KEY } from '../../src/modules/monitoring/browser-reports.controller.js';
import type { ErrorReporter } from '../../src/providers/sentry.js';
import { startTestApp, type TestApp } from './harness.js';

@Controller('probe')
class BrokenController {
  @Public()
  @Get('broken')
  broken(): never {
    throw new Error('synthetic server failure');
  }
}

let t: TestApp;
let alerts: MockInstance<ErrorReporter['capture']>;
// Where RateLimiter keeps the count, so the window can be inspected and ended.
const counter = `rl:${hashToken(BROWSER_REPORTS_KEY).slice(0, 32)}:a`;

beforeAll(async () => {
  t = await startTestApp({ controllers: [BrokenController] });
  alerts = vi.spyOn(t.app.get<ErrorReporter>(REPORTER), 'capture');
});
afterAll(() => t.close());
beforeEach(() => t.redis.del(counter));
afterEach(() => alerts.mockClear());

const ask = (url = t.url, headers: Record<string, string> = {}) =>
  fetch(`${url}/internal/browser-reports`, {
    method: 'POST',
    headers: {
      'x-wp-internal': t.config.internalApiSecret,
      origin: t.config.webOrigin,
      ...headers,
    },
  }).then((reply) => reply.status);

/** Another API process on the same database and Redis, without the harness reset. */
async function secondInstance(): Promise<{ url: string; app: NestExpressApplication }> {
  const app = await createApp(t.config, createLogger('silent'));
  await app.listen(0, '127.0.0.1');
  return { app, url: `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}` };
}

describe('daily slots for browser reports', () => {
  it(`gives ${LIMITS.browserReportsPerDay} a day and refuses the next`, async () => {
    for (let i = 0; i < LIMITS.browserReportsPerDay; i += 1) expect(await ask()).toBe(204);
    expect(await ask()).toBe(429);
    expect(alerts).not.toHaveBeenCalled();
  });

  it('keeps one count across a restart, two instances and parallel calls', async () => {
    const before = LIMITS.browserReportsPerDay - 10;
    const first = await secondInstance();
    const statuses = await Promise.all(
      Array.from({ length: before }, (_, i) => ask(i % 2 ? t.url : first.url)),
    );
    expect(statuses.filter((status) => status === 204)).toHaveLength(before);
    await first.app.close();

    const restarted = await secondInstance();
    const more = await Promise.all(
      Array.from({ length: 20 }, (_, i) => ask(i % 2 ? t.url : restarted.url)),
    );
    expect(more.filter((status) => status === 204)).toHaveLength(10);
    expect(more.filter((status) => status === 429)).toHaveLength(10);
    await restarted.app.close();
  });

  it('opens a new window when the 24 hours are over', async () => {
    expect(await ask()).toBe(204);
    const ttl = await t.redis.ttl(counter);
    expect(ttl).toBeGreaterThan(86_300);
    expect(ttl).toBeLessThanOrEqual(86_400);
    await t.redis.set(counter, String(LIMITS.browserReportsPerDay), 'KEEPTTL');
    expect(await ask()).toBe(429);
    await t.redis.pexpire(counter, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await ask()).toBe(204);
  });

  it('answers 503 without Redis, and reports nothing', async () => {
    const down = vi.spyOn(t.redis, 'eval').mockRejectedValue(new Error('connection lost'));
    expect(await ask()).toBe(503);
    down.mockRestore();
    expect(alerts).not.toHaveBeenCalled();
  });

  it.each([
    ['no secret', { 'x-wp-internal': '' }],
    ['a wrong secret', { 'x-wp-internal': 'not-the-secret' }],
    ['a client address from the proxy', { 'x-wp-client-ip': '203.0.113.7' }],
  ])('is not there with %s, and counts nothing', async (_name, headers) => {
    expect(await ask(t.url, headers)).toBe(404);
    expect(await t.redis.exists(counter)).toBe(0);
  });

  it('is not under the public prefix, and keeps the origin check', async () => {
    const prefixed = await fetch(`${t.url}/api/v1/internal/browser-reports`, {
      method: 'POST',
      headers: { 'x-wp-internal': t.config.internalApiSecret, origin: t.config.webOrigin },
    });
    expect(prefixed.status).toBe(404);
    expect(await ask(t.url, { origin: 'https://evil.example' })).toBe(403);
    expect(await t.redis.exists(counter)).toBe(0);
  });

  it('still reports server errors while the cap is used up', async () => {
    await t.redis.set(counter, String(LIMITS.browserReportsPerDay), 'EX', 86_400);
    expect(await ask()).toBe(429);
    expect((await fetch(`${t.url}/api/v1/probe/broken`)).status).toBe(500);
    expect(alerts).toHaveBeenCalledTimes(1);
  });
});

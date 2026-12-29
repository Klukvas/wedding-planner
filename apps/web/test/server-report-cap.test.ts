import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportStateDir } from '@wp/config/runtime';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/reporting/send', () => import('../src/lib/reporting/send.js'));
vi.mock('@/lib/reporting/slot', () => import('../src/lib/reporting/slot.js'));
vi.mock('@/lib/reporting/gate', () => import('../src/lib/reporting/gate.js'));

// No API, Redis or database in this file: the web server's cap has to hold while all are down.
const ORIGIN = 'https://app.example';
const SECRET = 'synthetic-internal-secret-for-tests-only';
const MESSAGE = 'Olena Kovalenko olena.kovalenko@example.test: allergic to peanuts';
const DIGEST = 'D1g3st4819';
const KEY = Symbol.for('wp.reportGate');

/** A local Sentry stand-in that counts events by their transaction (the route). */
async function receiver() {
  const routes: string[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const [, , event] = Buffer.concat(chunks).toString('utf8').split('\n');
      routes.push((JSON.parse(event ?? '{}') as { transaction?: string }).transaction ?? '?');
      response.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, routes, port: (server.address() as AddressInfo).port };
}

const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

const failure = () =>
  Object.assign(new TypeError(MESSAGE), {
    digest: DIGEST,
    stack: `TypeError: ${MESSAGE}\n    at renderGuests (/app/apps/web/.next/server/page.js:10:5)`,
  });

const context = (routePath: string) =>
  ({
    routerKind: 'App Router',
    routePath,
    routeType: 'render',
    renderSource: 'react-server-components',
    revalidateReason: undefined,
  }) as const;
const request = { path: '/uk/guests?q=Olena', method: 'GET', headers: {} };

describe('the web server error report cap', () => {
  let sentry: Awaited<ReturnType<typeof receiver>>;
  let api: { server: Server; url: string; asked: number; answer: number };
  let dir: string;
  let warnings: string[];

  beforeAll(async () => {
    sentry = await receiver();
    const server = createServer((_request, response) => {
      api.asked += 1;
      response.writeHead(api.answer).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    api = { server, url, asked: 0, answer: 204 };
  });
  afterAll(async () => {
    await close(sentry.server);
    await close(api.server);
  });
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as Record<symbol, unknown>)[KEY];
    sentry.routes.length = 0;
    api.asked = 0;
    api.answer = 204;
    dir = mkdtempSync(join(tmpdir(), 'web-report-cap-'));
    warnings = [];
    vi.spyOn(console, 'warn').mockImplementation((line: unknown) => {
      warnings.push(String(line));
    });
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('REPORT_STATE_DIR', dir);
    vi.stubEnv('SENTRY_DSN', `http://public@127.0.0.1:${sentry.port}/1`);
    vi.stubEnv('WEB_ORIGIN', ORIGIN);
    // Nothing listens here: the web-server path must never need the API.
    vi.stubEnv('API_INTERNAL_URL', 'http://127.0.0.1:9');
    vi.stubEnv('INTERNAL_API_SECRET', SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    delete (globalThis as Record<symbol, unknown>)[KEY];
    rmSync(dir, { recursive: true, force: true });
  });

  const instrumentation = async () => (await import('../src/instrumentation.js')).onRequestError;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it('sends 2 of 100 failing renders of one route, and another route still gets through', async () => {
    const onRequestError = await instrumentation();
    for (let i = 0; i < 100; i += 1) {
      await onRequestError(failure(), request, context('/[locale]/guests'));
    }
    await onRequestError(failure(), request, context('/[locale]/seating'));
    await settle();
    expect(sentry.routes.filter((r) => r === '/[locale]/guests')).toHaveLength(2);
    expect(sentry.routes.filter((r) => r === '/[locale]/seating')).toHaveLength(1);
    expect(api.asked).toBe(0);

    // The count is on disk, so a restart does not hand out a fresh budget.
    const file = readFileSync(join(dir, 'web.json'), 'utf8');
    expect(JSON.parse(file).ordinary.sent).toBe(3);
    // A drop line names the kind, never the message, the digest or the address.
    const drops = warnings.filter((w) => w.includes('not sent (cap)'));
    expect(drops).toEqual(['[web] Error report not sent (cap): TypeError /[locale]/guests']);
    for (const text of [file, ...warnings]) {
      expect(text).not.toContain(DIGEST);
      expect(text).not.toMatch(/Olena|peanut|example\.test|q=/);
    }
  });

  it('counts by class and route pattern only', async () => {
    const { serverReportKind } = await import('../src/lib/reporting/event.js');
    const kind = serverReportKind(failure(), '/[locale]/guests');
    expect(kind).toBe('TypeError /[locale]/guests');
    expect(serverReportKind(Object.assign(new Error('x'), { name: MESSAGE }), undefined)).toBe(
      'Error none',
    );
    // A pattern that is really an address loses its link token.
    expect(serverReportKind(failure(), '/i/Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z')).toBe(
      'TypeError /i/[redacted]',
    );
  });

  it('shares one state between two copies of the module', async () => {
    const first = await import('../src/lib/reporting/gate.js');
    vi.resetModules();
    const second = await import('../src/lib/reporting/gate.js');
    expect(second).not.toBe(first);
    expect(await first.allowServerReport('TypeError /a')).toBe(true);
    expect(await second.allowServerReport('TypeError /a')).toBe(true);
    expect(await first.allowServerReport('TypeError /a')).toBe(false);
    expect(await second.allowServerReport('TypeError /a')).toBe(false);
  });

  it('keeps browser reports and web-server reports out of each other budget', async () => {
    const onRequestError = await instrumentation();
    const gate = await import('../src/lib/reporting/gate.js');
    // Use up the whole web budget with new kinds.
    for (let i = 0; i < 18; i += 1) expect(await gate.allowServerReport(`Error /r${i}`)).toBe(true);
    expect(await gate.allowServerReport('Error /one-more')).toBe(false);

    vi.stubEnv('API_INTERNAL_URL', api.url);
    const { POST } = await import('../src/app/monitoring/route.js');
    const browser = () =>
      new Request(`${ORIGIN}/monitoring`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'TypeError', path: '/uk' }),
      });
    for (let i = 0; i < 25; i += 1) expect((await POST(browser())).status).toBe(204);
    await vi.waitFor(() => expect(sentry.routes.filter((r) => r === '/uk')).toHaveLength(25));
    expect(JSON.parse(readFileSync(join(dir, 'web.json'), 'utf8')).ordinary.sent).toBe(18);

    // And the other way: a fresh web budget is untouched by those 25 browser reports.
    delete (globalThis as Record<symbol, unknown>)[KEY];
    rmSync(join(dir, 'web.json'));
    await onRequestError(failure(), request, context('/[locale]'));
    await vi.waitFor(() => expect(sentry.routes).toContain('/[locale]'));
  });

  it('logs a dropped browser report once a minute per reason, with the reason only', async () => {
    const { logBrowserDrop } = await import('../src/lib/reporting/gate.js');
    const t = 1_800_000_000_000;
    logBrowserDrop('cap', t);
    logBrowserDrop('cap', t + 1_000);
    logBrowserDrop('unavailable', t + 2_000);
    logBrowserDrop('cap', t + 59_999);
    logBrowserDrop('cap', t + 60_000);
    expect(warnings).toEqual([
      '[web] Browser error report not sent: daily cap used up',
      '[web] Browser error report not sent: API unavailable',
      '[web] Browser error report not sent: daily cap used up',
    ]);
  });

  it('tells the drop reasons apart at /monitoring and logs no part of the report', async () => {
    vi.stubEnv('API_INTERNAL_URL', api.url);
    const { POST } = await import('../src/app/monitoring/route.js');
    const browser = () =>
      new Request(`${ORIGIN}/monitoring`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'TypeError', code: DIGEST, path: `/uk?q=${MESSAGE}` }),
      });
    api.answer = 429;
    for (let i = 0; i < 5; i += 1) expect((await POST(browser())).status).toBe(204);
    api.answer = 503;
    for (let i = 0; i < 5; i += 1) expect((await POST(browser())).status).toBe(204);
    await settle();
    expect(sentry.routes).toHaveLength(0);
    expect(warnings).toEqual([
      '[web] Browser error report not sent: daily cap used up',
      '[web] Browser error report not sent: API unavailable',
    ]);
  });

  it.each([
    ['in the fallback under the temp directory', false, 'using the fallback'],
    ['in memory when the fallback cannot be used either', true, 'in memory only'],
  ])('keeps the bound %s when the directory cannot be written', async (_, noFallback, says) => {
    const blocker = join(dir, 'not-a-directory');
    writeFileSync(blocker, '');
    vi.stubEnv('REPORT_STATE_DIR', blocker);
    // os.tmpdir() reads TMPDIR, so the fallback lands in this test's directory.
    vi.stubEnv('TMPDIR', noFallback ? blocker : dir);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      errors.push(String(line));
    });
    const onRequestError = await instrumentation();
    for (let i = 0; i < 10; i += 1) {
      await onRequestError(failure(), request, context('/[locale]/guests'));
    }
    await settle();
    expect(sentry.routes).toHaveLength(2);
    expect(errors.filter((e) => e.includes('Error report cap'))).toEqual([
      expect.stringContaining(says),
    ]);
    expect(errors.join('\n')).not.toContain(dir);
  });

  it('never breaks the response when the gate itself fails', async () => {
    (globalThis as Record<symbol, unknown>)[KEY] = {
      gate: Promise.reject(new Error('broken')),
      browserDropLoggedAt: {},
    };
    const onRequestError = await instrumentation();
    await expect(onRequestError(failure(), request, context('/[locale]'))).resolves.toBeUndefined();
    await settle();
    // A broken gate drops the report rather than lifting the bound.
    expect(sentry.routes).toHaveLength(0);
  });

  it('bounds an Edge copy in memory, without the file store', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    const { allowServerReport } = await import('../src/lib/reporting/gate.js');
    const sent: boolean[] = [];
    for (let i = 0; i < 10; i += 1) sent.push(await allowServerReport('TypeError /edge'));
    expect(sent.filter(Boolean)).toHaveLength(2);
    expect(() => readFileSync(join(dir, 'web.json'))).toThrow();
  });
});

describe('the directory of the report counts', () => {
  it('follows one rule for the API and the web server', () => {
    expect(reportStateDir({ NODE_ENV: 'production' }, '/tmp', 7)).toBe('/data/reports');
    expect(reportStateDir({ NODE_ENV: 'test' }, '/tmp/', 7)).toBe(
      '/tmp/wedding-planner-reports-test-7',
    );
    expect(reportStateDir({}, '/tmp', 7)).toBe('/tmp/wedding-planner-reports');
    expect(reportStateDir({ NODE_ENV: 'production', REPORT_STATE_DIR: '/srv/r' }, '/tmp', 7)).toBe(
      '/srv/r',
    );
  });
});

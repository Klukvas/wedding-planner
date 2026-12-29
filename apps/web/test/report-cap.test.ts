import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/reporting/send', () => import('../src/lib/reporting/send.js'));
vi.mock('@/lib/reporting/slot', () => import('../src/lib/reporting/slot.js'));
vi.mock('@/lib/reporting/gate', () => import('../src/lib/reporting/gate.js'));

const ORIGIN = 'https://app.example';
const SECRET = 'synthetic-internal-secret-for-tests-only';

interface Asked {
  url: string;
  method: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A local HTTP server that records what it got and answers with `answer`. */
async function listen(answer: (response: import('node:http').ServerResponse) => void) {
  const got: Asked[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      got.push({
        url: request.url ?? '',
        method: request.method ?? '',
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      answer(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, got, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

describe('daily cap on browser reports', () => {
  let sentry: Awaited<ReturnType<typeof listen>>;
  let api: Awaited<ReturnType<typeof listen>>;
  let apiAnswer: (response: import('node:http').ServerResponse) => void;

  beforeAll(async () => {
    sentry = await listen((response) => response.writeHead(200).end('{}'));
    api = await listen((response) => apiAnswer(response));
  });
  afterAll(async () => {
    await close(sentry.server);
    await close(api.server);
  });
  beforeEach(() => {
    // A fresh route module, so the per-minute counter starts at zero in every test.
    vi.resetModules();
    sentry.got.length = 0;
    api.got.length = 0;
    apiAnswer = (response) => response.writeHead(204).end();
    vi.stubEnv('SENTRY_DSN', `http://public@${sentry.url.slice('http://'.length)}/1`);
    vi.stubEnv('WEB_ORIGIN', ORIGIN);
    vi.stubEnv('API_INTERNAL_URL', api.url);
    vi.stubEnv('INTERNAL_API_SECRET', SECRET);
  });
  afterEach(() => vi.unstubAllEnvs());

  const route = async () => (await import('../src/app/monitoring/route.js')).POST;
  const post = (body: string, headers: Record<string, string> = {}) =>
    new Request(`${ORIGIN}/monitoring`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
      body,
    });
  const report = JSON.stringify({ name: 'TypeError', code: 'E_SEAT' });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it('sends only when the API answers exactly 204, and the browser never sees why', async () => {
    const POST = await route();
    const answers = [
      (r: import('node:http').ServerResponse) => r.writeHead(429).end('{"error":{}}'),
      (r: import('node:http').ServerResponse) => r.writeHead(503).end(),
      (r: import('node:http').ServerResponse) => r.writeHead(200).end('{}'),
      // A redirect is not followed: it could carry the secret somewhere else.
      (r: import('node:http').ServerResponse) =>
        r.writeHead(302, { location: `${sentry.url}/elsewhere` }).end(),
    ];
    for (const answer of answers) {
      apiAnswer = answer;
      const reply = await POST(post(report));
      expect([reply.status, await reply.text()]).toEqual([204, '']);
    }
    await settle();
    expect(api.got).toHaveLength(4);
    expect(sentry.got).toHaveLength(0);

    apiAnswer = (r) => r.writeHead(204).end();
    expect((await POST(post(report))).status).toBe(204);
    await vi.waitFor(() => expect(sentry.got).toHaveLength(1));
  });

  it('drops the report when the API refuses the connection or hangs past the timeout', async () => {
    const gone = await listen(() => {});
    await close(gone.server);
    vi.stubEnv('API_INTERNAL_URL', gone.url);
    const POST = await route();
    expect((await POST(post(report))).status).toBe(204);

    vi.stubEnv('API_INTERNAL_URL', api.url);
    apiAnswer = () => {}; // never answers
    const started = Date.now();
    expect((await POST(post(report))).status).toBe(204);
    expect(Date.now() - started).toBeLessThan(3_000);
    await settle();
    expect(sentry.got).toHaveLength(0);
  });

  it('asks with fresh headers: only the secret and the origin, nothing the proxy added', async () => {
    const POST = await route();
    const incoming = {
      cookie: 'wp_session=synthetic',
      'x-wp-internal': 'value-from-the-proxy',
      'x-wp-client-ip': '203.0.113.7',
      'x-forwarded-for': '203.0.113.7',
      authorization: 'Bearer synthetic',
    };
    await POST(post(report, incoming));
    await vi.waitFor(() => expect(sentry.got).toHaveLength(1));
    const [asked] = api.got as [Asked];
    expect([asked.method, asked.url, asked.body]).toEqual([
      'POST',
      '/internal/browser-reports',
      '',
    ]);
    expect(asked.headers['x-wp-internal']).toBe(SECRET);
    expect(asked.headers.origin).toBe(ORIGIN);
    for (const name of ['cookie', 'x-wp-client-ip', 'x-forwarded-for', 'authorization']) {
      expect(asked.headers[name]).toBeUndefined();
    }
    // The secret goes to the API only.
    expect(JSON.stringify(sentry.got)).not.toContain(SECRET);
  });

  it('never asks for a slot for junk, a wrong origin or with Sentry off', async () => {
    const POST = await route();
    expect((await POST(post(report, { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await POST(post('{"name":'))).status).toBe(400);
    expect((await POST(post('{"code":"E_SEAT"}'))).status).toBe(400);
    expect((await POST(post('x'.repeat(16_001)))).status).toBe(413);
    vi.stubEnv('SENTRY_DSN', '');
    expect((await POST(post(report))).status).toBe(404);
    await settle();
    expect(api.got).toHaveLength(0);
  });

  it('still holds the per-minute limit before asking', async () => {
    const POST = await route();
    for (let i = 0; i < 60; i += 1) await POST(post(report));
    expect((await POST(post(report))).status).toBe(429);
    expect(api.got).toHaveLength(60);
  });

  it('sends web-server errors without asking the API, even with its cap used up', async () => {
    // A fresh web budget, so counts from other tests in this worker cannot interfere.
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('wp.reportGate')];
    apiAnswer = (r) => r.writeHead(429).end();
    const { onRequestError } = await import('../src/instrumentation.js');
    await onRequestError(
      new TypeError('synthetic'),
      { path: '/uk', method: 'GET', headers: {} },
      {
        routerKind: 'App Router',
        routePath: '/[locale]',
        routeType: 'render',
        renderSource: 'react-server-components',
        revalidateReason: undefined,
      },
    );
    await vi.waitFor(() => expect(sentry.got).toHaveLength(1));
    expect(api.got).toHaveLength(0);
  });
});

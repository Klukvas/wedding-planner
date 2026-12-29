import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorReport, parseDsn, scrubPath, sentryEvent } from '../src/lib/reporting/event.js';

// The app's own alias, pointed at the real modules.
vi.mock('@/lib/reporting/send', () => import('../src/lib/reporting/send.js'));
vi.mock('@/lib/reporting/enabled', () => import('../src/lib/reporting/enabled.js'));
vi.mock('@/styles/fonts/cabinet.css', () => ({}));

const TOKEN = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z';
const meta = { id: 'a'.repeat(32), time: '2027-01-01T00:00:00Z', environment: 'test' } as const;

describe('error reports', () => {
  it('keeps personal links out of the path and the stack', () => {
    for (const path of [`/i/${TOKEN}`, `/t/${TOKEN}?from=sms`]) {
      expect(scrubPath(path)).not.toContain(TOKEN);
    }
    const error = new Error(`Request to /i/${TOKEN} failed`);
    error.stack = `Error: x\n    at load (https://app.example/i/${TOKEN}?a=1:10:5)`;
    const event = sentryEvent(errorReport(error, `/i/${TOKEN}`), { ...meta, source: 'browser' });
    expect(JSON.stringify(event)).not.toContain(TOKEN);
  });

  it('sends no message at all: names need no quotes to give a person away', () => {
    const error = Object.assign(new TypeError('Olena Kovalenko: allergic to peanuts'), {
      code: 'E_SEAT',
    });
    error.stack = `TypeError: ${error.message}\n    at save (https://app.example/_next/a.js:1:2)`;
    const report = errorReport(error);
    const event = sentryEvent(report, { ...meta, source: 'browser' });
    expect(JSON.stringify([report, event])).not.toMatch(/Olena|peanut/);
    expect(event.exception.values[0]).toMatchObject({
      type: 'TypeError',
      value: 'E_SEAT',
      stacktrace: { frames: [{ function: 'save', lineno: 1, colno: 2 }] },
    });
  });

  it('keeps sentences out of the type, the code and the frames', () => {
    const event = sentryEvent(
      {
        name: 'Olena Kovalenko',
        code: 'Olena Kovalenko',
        stack: 'at Olena: peanuts (Olena Kovalenko:1:2)',
      },
      { ...meta, source: 'browser' },
    );
    expect(JSON.stringify(event)).not.toMatch(/Olena|peanut/);
  });

  it('reads where to send from the DSN and refuses a broken one', () => {
    expect(parseDsn('https://key@errors.example/42')).toEqual({
      url: 'https://errors.example/api/42/envelope/',
      key: 'key',
    });
    expect(parseDsn('https://errors.example/42')).toBeNull();
    expect(parseDsn('not a dsn')).toBeNull();
  });
});

// Synthetic guest data: none of it may reach the reporting service in any form.
const SECRETS = {
  name: 'Olena Kovalenko',
  phone: '+380501234567',
  email: 'olena.k@example.test',
  note: 'allergic to peanuts',
  token: TOKEN,
  cookie: 'wp_session=Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2',
  body: 'seat-request-Qw7Er8Ty9',
  query: 'group=Kovalenko-family',
};
const MESSAGE = `${SECRETS.name} ${SECRETS.phone} ${SECRETS.email} ${SECRETS.note} /t/${TOKEN}`;
const STACK = [
  `TypeError: ${MESSAGE}`,
  `    at saveSeat (https://app.example/_next/static/chunks/seat.js:12:34)`,
  `    at load (https://app.example/t/${TOKEN}?${SECRETS.query}:10:5)`,
].join('\n');
const ORIGIN = 'https://app.example';

interface Received {
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

describe('delivery to a local receiver', () => {
  let server: Server;
  let dsn: string;
  const received: Received[] = [];
  const saved = { dsn: process.env.SENTRY_DSN, origin: process.env.WEB_ORIGIN };

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        received.push({
          url: request.url ?? '',
          headers: request.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        response.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    dsn = `http://public@127.0.0.1:${(server.address() as AddressInfo).port}/1`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(() => {
    received.length = 0;
    process.env.WEB_ORIGIN = ORIGIN;
  });
  afterEach(() => {
    for (const [key, value] of [
      ['SENTRY_DSN', saved.dsn],
      ['WEB_ORIGIN', saved.origin],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const error = () => Object.assign(new TypeError(MESSAGE), { code: 'E_SEAT', stack: STACK });

  /** The one event that arrived, checked byte by byte for every synthetic value. */
  async function delivered() {
    await vi.waitFor(() => expect(received).toHaveLength(1));
    const [{ url, headers, body }] = received as [Received];
    expect(url).toBe('/api/1/envelope/');
    const raw = JSON.stringify(headers) + body;
    for (const value of Object.values(SECRETS)) expect(raw).not.toContain(value);
    expect(raw).not.toMatch(/Olena|Kovalenko|peanut/i);
    const [, item, event] = body.split('\n').map((line) => JSON.parse(line));
    expect(item).toEqual({ type: 'event' });
    return event;
  }

  async function nothingSent() {
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toHaveLength(0);
  }

  const request = {
    path: `/t/${TOKEN}?${SECRETS.query}`,
    method: 'POST',
    headers: { cookie: SECRETS.cookie, authorization: `Bearer ${TOKEN}` },
  };
  const context = {
    routerKind: 'App Router',
    routePath: '/t/[token]',
    routeType: 'render',
    renderSource: 'react-server-components',
    revalidateReason: undefined,
  } as const;

  it('delivers server render failures as type, code, frames and the route pattern', async () => {
    process.env.SENTRY_DSN = dsn;
    const { onRequestError } = await import('../src/instrumentation.js');
    await onRequestError(error(), request, context);
    const event = await delivered();
    expect(event).toMatchObject({
      tags: { source: 'web-server' },
      transaction: '/t/[redacted]',
      exception: {
        values: [{ type: 'TypeError', value: 'E_SEAT', stacktrace: { frames: [{}, {}] } }],
      },
    });
    expect(event.exception.values[0].stacktrace.frames.at(-1).function).toBe('saveSeat');
  });

  const post = (body: string, headers: Record<string, string> = {}) =>
    new Request(`${ORIGIN}/monitoring`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie: SECRETS.cookie,
        'content-type': 'application/json',
        ...headers,
      },
      body,
    });
  const browserReport = () =>
    JSON.stringify({
      name: 'TypeError',
      code: 'E_SEAT',
      stack: STACK,
      path: `/t/${TOKEN}?${SECRETS.query}`,
      message: MESSAGE,
      extra: SECRETS.body,
    });

  it('forwards browser reports from /monitoring with the path masked', async () => {
    process.env.SENTRY_DSN = dsn;
    const { POST } = await import('../src/app/monitoring/route.js');
    expect((await POST(post(browserReport()))).status).toBe(204);
    const event = await delivered();
    expect(event).toMatchObject({
      tags: { source: 'browser' },
      exception: { values: [{ type: 'TypeError', value: 'E_SEAT' }] },
    });
    expect(event.transaction).toMatch(/^\/t\//);
    expect(event.exception.values[0].stacktrace.frames).toHaveLength(2);
  });

  it('refuses a wrong origin, a body too large and a malformed one', async () => {
    process.env.SENTRY_DSN = dsn;
    const { POST } = await import('../src/app/monitoring/route.js');
    expect((await POST(post(browserReport(), { origin: 'https://evil.example' }))).status).toBe(
      403,
    );
    expect((await POST(post('x'.repeat(16_001)))).status).toBe(413);
    expect((await POST(post('{}', { 'content-length': '20000' }))).status).toBe(413);
    expect((await POST(post('{"name":'))).status).toBe(400);
    expect((await POST(post('{"code":"E_SEAT"}'))).status).toBe(400);
    expect((await POST(post('null'))).status).toBe(400);
    await nothingSent();
  });

  it('sends nothing without a DSN, and /monitoring is not there', async () => {
    delete process.env.SENTRY_DSN;
    const { onRequestError } = await import('../src/instrumentation.js');
    const { POST } = await import('../src/app/monitoring/route.js');
    await onRequestError(error(), request, context);
    expect((await POST(post(browserReport()))).status).toBe(404);
    await nothingSent();
  });
});

describe('the run-time switch', () => {
  const element = (marked: boolean) => ({
    lang: 'en',
    hasAttribute: (name: string) => marked && name === 'data-report',
  });
  const load = async () => {
    vi.resetModules();
    return import('../src/lib/reporting/enabled.js');
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.doUnmock('@/lib/reporting/browser');
  });

  it('marks the page with a bare attribute, never the DSN', async () => {
    const { reportMark } = await load();
    const dsn = 'https://k3yAbc@o123.ingest.de.sentry.io/4567';
    expect(reportMark(dsn)).toEqual({ 'data-report': '' });
    expect(JSON.stringify(reportMark(dsn))).not.toMatch(/k3yAbc|o123|sentry|4567/);
    expect(reportMark(undefined)).toEqual({});
    expect(reportMark('')).toEqual({});
    const layout = readFileSync(new URL('../src/app/layout.tsx', import.meta.url), 'utf8');
    expect(layout).toMatch(
      /<html lang=\{await getLocale\(\)\} \{\.\.\.reportMark\(process\.env\.SENTRY_DSN\)\}>/,
    );
  });

  it('is off without the mark and off on the server', async () => {
    let { reportingEnabled } = await load();
    expect(reportingEnabled()).toBe(false);
    ({ reportingEnabled } = await load());
    vi.stubGlobal('document', { documentElement: element(false) });
    expect(reportingEnabled()).toBe(false);
  });

  it('stays on after global-error replaced the document element, and global-error reports', async () => {
    const page = { documentElement: element(true) };
    vi.stubGlobal('document', page);
    const { reportingEnabled } = await load();
    // What instrumentation-client does before anything renders.
    expect(reportingEnabled()).toBe(true);
    page.documentElement = element(false);
    expect(reportingEnabled()).toBe(true);

    const reportError = vi.fn();
    vi.doMock('@/lib/reporting/browser', () => ({ reportError, listen: vi.fn() }));
    const { default: GlobalError } = await import('../src/app/global-error.js');
    renderToStaticMarkup(createElement(GlobalError, { error: new Error('x'), retry: () => {} }));
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledOnce());
  });
});

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const apiDir = fileURLToPath(new URL('../..', import.meta.url));
const reporterModule = fileURLToPath(new URL('../../src/providers/sentry.ts', import.meta.url));

// Synthetic values only; none may appear in anything the reporter sends.
const PERSON = {
  name: 'Olena Kovalenko',
  phone: '+380671234567',
  email: 'olena.kovalenko@example.test',
  diet: 'severe peanut allergy',
  token: 'tokZq81LmXw4Rt',
};
const LINK = {
  unsubscribe: 'unsubTok7Hq2Lw9Xc',
  share: 'shareTok3Kp8Vn1Za',
  slug: 'olenaandtaras',
  publicId: 'pubWed5Ty6Ui',
  guestId: 'pubGst2Mx0Qr',
  subdomain: 'kovalenkostudio',
  logo: 'logoFile8Hh3Jj',
  media: 'mediaFile4Ss9Dd',
  fileName: 'taras-family.jpg',
  group: 'kovalenkofamily',
  cookie: 'sessCookie6Bb1Nn',
  bearer: 'bearerTok2Cc7Vv',
};
const SECRETS = [...Object.values(PERSON), ...Object.values(LINK)];

// Every parameterised public route of the API, plus the public routes that take a link token
// in the body; each one gets a query, which maskUrl does not know.
const ROUTES = [
  ['GET', `/public/unsubscribe/${LINK.unsubscribe}`],
  ['POST', `/public/unsubscribe/${LINK.unsubscribe}`],
  ['POST', `/public/unsubscribe/${LINK.unsubscribe}/resubscribe`],
  ['GET', `/public/timeline-shares/${LINK.share}`],
  ['GET', `/public/finder/${LINK.slug}`],
  ['POST', `/public/finder/${LINK.slug}/search`],
  ['GET', `/public/weddings/${LINK.publicId}`],
  ['GET', `/public/brand/${LINK.subdomain}`],
  ['GET', `/public/brand-logos/${LINK.logo}`],
  ['POST', '/public/guest-sessions'],
  ['GET', `/guest/${LINK.guestId}`],
  ['POST', `/guest/${LINK.guestId}/opened`],
  ['PUT', `/guest/${LINK.guestId}/rsvp`],
  ['POST', `/guest/${LINK.guestId}/dietary/withdraw`],
  ['POST', `/guest/${LINK.guestId}/plus-ones/remove`],
  ['GET', `/guest/${LINK.guestId}/personal-link`],
  ['GET', `/guest/${LINK.guestId}/media/${LINK.media}/${LINK.fileName}`],
  ['POST', '/auth/verify'],
  ['POST', '/auth/reset'],
  ['POST', '/team-invites/preview'],
  ['POST', '/team-invites/accept'],
  ['POST', '/billing/webhooks/fake'],
].map(([method, path]) => ({
  method,
  path: `/api/v1${path}?group=${LINK.group}&token=${PERSON.token}#${PERSON.name}`,
}));

// Runs in a child process: the SDK is global and must not leak into other test files.
const CHILD = `
const { createErrorReporter } = await import(process.env.REPORTER_MODULE);
const Sentry = await import('@sentry/node');
const http = await import('node:http');
const { default: express } = await import('express');
const P = JSON.parse(process.env.PERSON);
const L = JSON.parse(process.env.LINK);
const routes = JSON.parse(process.env.ROUTES);
// Every route fails at the same place, which the cap would count as one kind; the cap has its
// own tests (server-report-cap.test.ts), here each event has to arrive.
const many = { total: 1000, repeats: 1000, firstPerKind: 1000 };
const reporter = createErrorReporter(process.env.DSN || undefined, 'test', {
  budget: 'api',
  directory: process.env.REPORT_DIR,
  logger: { warn: (line) => console.error(line) },
  limits: { windowHours: 24, perKindEveryMinutes: 60, newKindAfterDays: 7, kindsRemembered: 200, ordinary: many, alerts: many },
});

// The SDK drops an event equal to the one before (it compares the innermost cause), so each
// error and cause names where it happened, which also puts the link token into both.
const failure = (where) =>
  Object.assign(
    new Error(P.name + ' ' + P.phone + ' ' + P.email + ': ' + P.diet + ' ' + P.token + ' ' + where, {
      cause: new Error('lookup failed for ' + P.email + ' ' + P.token + ' ' + where),
    }),
    { code: 'internal_error' },
  );

const thirdParty = (path) =>
  new Promise((resolve) => {
    const request = http.request(process.env.THIRD_PARTY + path, { method: 'POST' }, (res) => {
      res.resume();
      res.on('end', resolve);
    });
    request.on('error', resolve);
    request.end();
  });

// Express with its JSON parser, as Nest runs it, and an error handler like the ErrorFilter.
const app = express();
app.use(express.json());
app.use(async (req, _res, next) => {
  // A real handler calls a provider before it fails; trace headers must not reach it.
  await fetch(process.env.THIRD_PARTY + '/fetch', { method: 'POST' }).catch(() => undefined);
  await thirdParty('/http');
  next(failure(req.method + ' ' + req.originalUrl));
});
app.use((error, _req, res, _next) => {
  reporter.capture(error);
  res.status(500).end();
});
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
for (const route of routes) {
  const response = await fetch(base + route.path, {
    method: route.method,
    headers: {
      cookie: 'wp_session=' + L.cookie,
      authorization: 'Bearer ' + L.bearer,
      'content-type': 'application/json',
    },
    body: route.method === 'GET' ? undefined : JSON.stringify({ ...P, token: P.token }),
  });
  await response.arrayBuffer();
}
await new Promise((resolve) => server.close(resolve));

// As the worker reports a failed job: outside any request.
reporter.capture(failure('job'));
await Sentry.flush(5000);
console.log('captured');

// Last, because without a DSN Node ends the process on it.
Promise.reject(failure('rejection'));
await new Promise((resolve) => setTimeout(resolve, 300));
await Sentry.flush(5000);
console.log('done');
`;

interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

async function receiver() {
  const received: Received[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const body = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw;
      received.push({ path: req.url ?? '', headers: req.headers, body });
      res.statusCode = 200;
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { received, server, origin: `http://127.0.0.1:${port}` };
}

function runChild(env: Record<string, string>, script = CHILD) {
  const reportDir = mkdtempSync(join(tmpdir(), 'error-receiver-'));
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      {
        cwd: apiDir,
        env: {
          PATH: process.env.PATH ?? '',
          TSX_TSCONFIG_PATH: `${apiDir}/tsconfig.json`,
          REPORTER_MODULE: reporterModule,
          PERSON: JSON.stringify(PERSON),
          LINK: JSON.stringify(LINK),
          ROUTES: JSON.stringify(ROUTES),
          REPORT_DIR: reportDir,
          ...env,
        },
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => child.kill('SIGKILL'), 40_000);
    child.on('close', (status) => {
      clearTimeout(timer);
      rmSync(reportDir, { recursive: true, force: true });
      resolve({ status, stdout, stderr });
    });
  });
}

interface Item {
  header: Record<string, unknown>;
  payload: Record<string, unknown> | string;
}

/** Envelope: a header line, then a header and a payload line per item. */
function items(body: Buffer): Item[] {
  const lines = body.toString('utf8').split('\n').filter(Boolean);
  const out: Item[] = [];
  for (let i = 1; i + 1 < lines.length; i += 2) {
    const payload = lines[i + 1]!;
    out.push({
      header: JSON.parse(lines[i]!) as Record<string, unknown>,
      payload: payload.startsWith('{') ? (JSON.parse(payload) as Record<string, unknown>) : payload,
    });
  }
  return out;
}

/** Each place a synthetic value shows up, decoded the ways a URL or JSON may carry it. */
function leaks(where: string, text: string): string[] {
  const variants = [text];
  try {
    variants.push(decodeURIComponent(text));
  } catch {
    // Not URL-encoded as a whole; the raw text is still searched.
  }
  variants.push(text.replace(/\+/g, ' '));
  const found = SECRETS.filter((secret) =>
    variants.some((variant) => variant.toLowerCase().includes(secret.toLowerCase())),
  );
  return found.map((secret) => `${where}: ${secret}`);
}

describe('error reports through the real SDK to a local receiver', () => {
  let sink: Awaited<ReturnType<typeof receiver>>;
  let run: Awaited<ReturnType<typeof runChild>>;

  beforeAll(async () => {
    sink = await receiver();
    const { port } = new URL(sink.origin);
    run = await runChild({
      DSN: `http://publickey@127.0.0.1:${port}/1`,
      THIRD_PARTY: `${sink.origin}/third-party`,
    });
  }, 60_000);

  afterAll(() => sink.server.close());

  const envelopes = () => sink.received.filter((r) => r.path.startsWith('/api/1/envelope/'));
  const events = () =>
    envelopes()
      .flatMap((r) => items(r.body))
      .filter((item) => item.header.type === 'event')
      .map((item) => item.payload as Record<string, unknown>);

  it('delivers every event with the type, a fixed code and stack frames', () => {
    expect(run.stdout, run.stderr).toContain('done');
    // One per request, the job failure outside a request and the unhandled rejection.
    expect(events()).toHaveLength(ROUTES.length + 2);
    for (const event of events()) {
      const values = (event.exception as { values: Record<string, unknown>[] }).values;
      const top = values.at(-1)!;
      expect(top.type).toBe('Error');
      expect(top.value).toBe('internal_error');
      const frames = (top.stacktrace as { frames: unknown[] } | undefined)?.frames ?? [];
      expect(frames.length).toBeGreaterThan(0);
    }
  });

  it('keeps request url and transaction free of queries, fragments, tokens and ids', () => {
    const inRequest = events().filter((event) => event.request);
    expect(inRequest).toHaveLength(ROUTES.length);
    const shown = inRequest.map((event) => ({
      url: (event.request as { url?: string }).url,
      transaction: event.transaction,
    }));
    for (const { url, transaction } of shown) {
      expect(url).toMatch(/^http:\/\/[^/]+\/api\/v1\/[^?#]+$/);
      expect(String(transaction ?? '')).not.toMatch(/[?#]/);
    }
    expect(shown.flatMap((entry, i) => leaks(`route ${i}`, JSON.stringify(entry)))).toEqual([]);
  });

  it('sends none of the synthetic values in any byte or header', () => {
    const found = sink.received.flatMap((request) => [
      ...leaks(`${request.path} body`, request.body.toString('utf8')),
      ...leaks(`${request.path} headers`, JSON.stringify(request.headers)),
    ]);
    expect(found).toEqual([]);
  });

  it('adds no trace headers to outgoing requests', () => {
    const outgoing = sink.received.filter((r) => r.path.startsWith('/third-party'));
    expect(outgoing).toHaveLength(ROUTES.length * 2);
    const traced = outgoing.filter((r) => r.headers['sentry-trace'] || r.headers.baggage);
    expect(traced.map((r) => [r.path, r.headers['sentry-trace'], r.headers.baggage])).toEqual([]);
  });
});

// A database that cannot be reached: Prisma names its address in the message, and the SDK reads
// the stack header too, so every message line with " at " in it would become a frame.
const ADDRESS = '127.0.0.1:29432';
const HOST = 'db.internal.test:29432';
const DATABASE_CHILD = `
const { createErrorReporter } = await import(process.env.REPORTER_MODULE);
const Sentry = await import('@sentry/node');
const P = JSON.parse(process.env.PERSON);
const reporter = createErrorReporter(process.env.DSN, 'test', {
  budget: 'api',
  directory: process.env.REPORT_DIR,
  logger: { warn: (line) => console.error(line) },
});
class PrismaClientInitializationError extends Error {
  get name() { return 'PrismaClientInitializationError'; }
}
const unreachable = (more = '') =>
  new PrismaClientInitializationError(
    "Can't reach database server at \\\`${ADDRESS}\\\`\\n\\nPlease make sure your database server is running at \\\`${ADDRESS}\\\`." +
      '\\n    at ${HOST}\\n    at ' + P.name + more,
  );
function connectDatabase() {
  // A line that imitates a whole frame can only be told apart for the error itself.
  return unreachable('\\n    at ' + P.diet + ' (/srv/app/' + P.token + '.js:1:1)');
}
function loadGuests() {
  return new Error('loading guests failed', { cause: unreachable() });
}
reporter.capture(connectDatabase());
reporter.capture(loadGuests());
await Sentry.flush(5000);
console.log('done');
`;

describe('error reports of a database that cannot be reached', () => {
  let sink: Awaited<ReturnType<typeof receiver>>;
  let run: Awaited<ReturnType<typeof runChild>>;

  beforeAll(async () => {
    sink = await receiver();
    const { port } = new URL(sink.origin);
    run = await runChild({ DSN: `http://publickey@127.0.0.1:${port}/1` }, DATABASE_CHILD);
  }, 60_000);

  afterAll(() => sink.server.close());

  const events = () =>
    sink.received
      .filter((r) => r.path.startsWith('/api/1/envelope/'))
      .flatMap((r) => items(r.body))
      .filter((item) => item.header.type === 'event')
      .map((item) => item.payload as Record<string, unknown>);
  type Value = { type?: string; value?: string; stacktrace?: { frames?: Frame[] } };
  type Frame = { function?: string; filename?: string };
  const valuesOf = (event: Record<string, unknown>) =>
    (event.exception as { values: Value[] }).values;

  it('sends no address, host, port or message line anywhere, the error or its cause', () => {
    expect(run.stdout, run.stderr).toContain('done');
    expect(events()).toHaveLength(2);
    for (const event of events()) {
      const text = JSON.stringify(event);
      for (const part of [ADDRESS, HOST, ':29432', 'Please make sure', "Can't reach"])
        expect(text).not.toContain(part);
      expect(leaks('event', text)).toEqual([]);
    }
  });

  it('keeps the real frames of the error and of its cause', () => {
    // Envelopes may arrive in any order.
    const all = events().map(valuesOf);
    const own = all.find((values) => values.length === 1);
    const wrapped = all.find((values) => values.length === 2);
    const functions = (value: Value | undefined) =>
      (value?.stacktrace?.frames ?? []).map((frame) => frame.function);
    expect(own).toHaveLength(1);
    expect(own![0]!.value).toBe('Database error');
    expect(functions(own![0])).toContain('connectDatabase');
    // The cause first, then the error that wraps it.
    expect(wrapped!.map((value) => value.value)).toEqual(['Database error', 'Database error']);
    expect(functions(wrapped![0])).toContain('unreachable');
    expect(functions(wrapped![1])).toContain('loadGuests');
    for (const value of [...own!, ...wrapped!])
      for (const frame of value.stacktrace?.frames ?? [])
        expect(frame.filename ?? '/').toMatch(/^(?:\/|node:|<anonymous>$)/);
  });
});

describe('error reports without a DSN', () => {
  it('send nothing at all', async () => {
    const sink = await receiver();
    try {
      const run = await runChild({ THIRD_PARTY: `${sink.origin}/third-party` });
      expect(run.stdout, run.stderr).toContain('captured');
      expect(sink.received.filter((r) => !r.path.startsWith('/third-party'))).toEqual([]);
      const traced = sink.received.filter((r) => r.headers['sentry-trace'] || r.headers.baggage);
      expect(traced).toEqual([]);
    } finally {
      sink.server.close();
    }
  }, 60_000);
});

import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { LIMITS } from '@wp/config/limits';
import { createReportGate } from '@wp/core/report-store';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotificationLease } from '../../src/infra/notification-lease.js';
import { BillingAlerts } from '../../src/modules/billing/alerts.js';
import { reportInput } from '../../src/providers/report-kind.js';
import { OperatorAlert } from '../../src/providers/sentry.js';

// No Redis or database anywhere in this file: the cap has to hold while both are down.
const apiDir = fileURLToPath(new URL('../..', import.meta.url));
const src = (path: string) => fileURLToPath(new URL(`../../src/${path}`, import.meta.url));
const EMAIL = 'olena.kovalenko@example.test';

/** Envelopes from the SDK, reduced to the place each event failed at. */
async function receiver() {
  const places: string[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const body = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw;
      const lines = body.toString('utf8').split('\n').filter(Boolean);
      for (let i = 1; i + 1 < lines.length; i += 2) {
        if ((JSON.parse(lines[i]!) as { type?: string }).type !== 'event') continue;
        const event = JSON.parse(lines[i + 1]!) as {
          exception?: {
            values?: {
              type?: string;
              value?: string;
              stacktrace?: { frames?: { function?: string }[] };
            }[];
          };
        };
        const top = event.exception?.values?.at(-1);
        // An alert keeps its text, which names the place it was raised at in these tests.
        if (top?.type === 'OperatorAlert') places.push(top.value ?? '?');
        else places.push(top?.stacktrace?.frames?.at(-1)?.function ?? '?');
      }
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { places, server, dsn: `http://publickey@127.0.0.1:${port}/1` };
}

// Errors get a stack in our own code, so the place is known; the message holds an address and
// a number, as real ones hold ids, so the SDK's own dedupe of equal events does not hide the cap.
const PRELUDE = `
const Sentry = await import('@sentry/node');
const { createErrorReporter, OperatorAlert } = await import(process.env.SENTRY_MODULE);
const { createLogger } = await import(process.env.LOGGER_MODULE);
const logger = createLogger('info');
let n = 0;
// The stack header repeats the message, as V8 writes it; the kind reads only what follows.
const at = (place, extra = {}, Type = Error) => {
  const message = 'failed for ${EMAIL} ' + (n += 1);
  return Object.assign(new Type(message), {
    stack: Type.name + ': ' + message + '\\n    at ' + place + ' (' + process.env.API_DIR + 'src/modules/fake/' + place + '.ts:1:1)',
    ...extra,
  });
};
// As alerts.ts takes it: the stack of an Error without a message.
const raisedAt = (place) => at(place).stack.replace(/^.*/, 'Error');
class PrismaClientKnownRequestError extends Error {}
const startReporter = (budget = 'api') =>
  createErrorReporter(process.env.DSN, 'test', { budget, directory: process.env.REPORT_DIR, logger });
`;

let dir: string;
let sink: Awaited<ReturnType<typeof receiver>>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'report-cap-'));
  sink = await receiver();
});
afterEach(() => {
  sink.server.close();
  rmSync(dir, { recursive: true, force: true });
});

function run(script: string) {
  return new Promise<{ status: number | null; stdout: string }>((resolve) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', PRELUDE + script],
      {
        cwd: apiDir,
        env: {
          PATH: process.env.PATH ?? '',
          TSX_TSCONFIG_PATH: `${apiDir}/tsconfig.json`,
          API_DIR: apiDir,
          SENTRY_MODULE: src('providers/sentry.ts'),
          LOGGER_MODULE: src('common/logger.ts'),
          STARTUP_MODULE: src('common/startup.ts'),
          WORKER_MODULE: src('worker.module.ts'),
          REPORT_DIR: dir,
          DSN: sink.dsn,
        },
      },
    );
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout });
    });
  });
}

const count = (places: string[], place: string) => places.filter((p) => p === place).length;
const logLines = (stdout: string) =>
  stdout
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as { msg: string });

describe('the error report cap with the real SDK', () => {
  it('cuts a flood to 2, still lets new kinds through and logs drops without the message', async () => {
    const { stdout } = await run(`
startReporter();
// The client drops what is beyond 64 events in progress before beforeSend, so the flood comes
// in parts and every one of the 100 reaches the cap.
for (let i = 0; i < 100; i += 1) {
  Sentry.captureException(at('flood'));
  if (i % 50 === 49) await Sentry.flush(5000);
}
Sentry.captureException(at('elsewhere'));
for (const code of ['P2002', 'P2025'])
  for (let i = 0; i < 3; i += 1)
    Sentry.captureException(at('prisma', { code }, PrismaClientKnownRequestError));
await Sentry.flush(5000);
`);
    expect(count(sink.places, 'flood'), stdout).toBe(2);
    // Same class at another place, and one class with two codes, are kinds of their own.
    expect(count(sink.places, 'elsewhere')).toBe(1);
    expect(count(sink.places, 'prisma')).toBe(4);
    const drops = logLines(stdout).filter((line) => line.msg.includes('not sent (cap)'));
    expect(drops.map((line) => line.msg)).toContain(
      '[api] Error report not sent (cap): Error apps/api/src/modules/fake/flood.ts:flood',
    );
    expect(stdout).not.toContain(EMAIL);
    expect(stdout).not.toContain('failed for');
  }, 40_000);

  it('keeps operator alerts and ordinary errors apart, both ways', async () => {
    const alert = (place: string) =>
      `Sentry.captureException(new OperatorAlert('${place}', raisedAt('${place}')));`;
    await run(`
startReporter();
for (let i = 0; i < 30; i += 1) Sentry.captureException(at('ordinary' + i));
${alert('alertA')}
await Sentry.flush(5000);
`);
    expect(sink.places.filter((p) => p.startsWith('ordinary'))).toHaveLength(18);
    expect(count(sink.places, 'alertA')).toBe(1);

    rmSync(dir, { recursive: true, force: true });
    sink.places.length = 0;
    await run(`
startReporter();
for (let i = 0; i < 10; i += 1)
  Sentry.captureException(new OperatorAlert('alert' + i, raisedAt('alert' + i)));
Sentry.captureException(at('ordinary'));
await Sentry.flush(5000);
`);
    expect(sink.places.filter((p) => p.startsWith('alert'))).toHaveLength(6);
    expect(count(sink.places, 'ordinary')).toBe(1);
  }, 60_000);

  it('gates what the SDK catches by itself', async () => {
    const { status } = await run(`
startReporter();
Sentry.captureException(at('known'));
Sentry.captureException(at('known'));
for (let i = 0; i < 5; i += 1) Promise.reject(at('known'));
for (let i = 0; i < 3; i += 1) Promise.reject(at('rejected'));
await new Promise((resolve) => setTimeout(resolve, 300));
await Sentry.flush(5000);
setTimeout(() => { throw at('known'); });
setTimeout(() => process.exit(7), 5000);
`);
    expect(status).toBe(1);
    expect(count(sink.places, 'known')).toBe(2);
    expect(count(sink.places, 'rejected')).toBe(2);
  }, 40_000);

  it('continues the count in a second process with the same directory', async () => {
    const script = `startReporter();
for (let i = 0; i < 5; i += 1) Sentry.captureException(at('again'));
await Sentry.flush(5000);`;
    await run(script);
    await run(script);
    expect(count(sink.places, 'again')).toBe(2);
  }, 60_000);

  it('gives command line tools the cli budget, never the worker one', async () => {
    await run(`
const { WorkerModule } = await import(process.env.WORKER_MODULE);
const platform = WorkerModule.forRoot({}, logger).imports[0];
const REPORTER = platform.exports[2];
const provider = platform.providers.find((p) => p.provide === REPORTER);
provider.useFactory({ sentryDsn: process.env.DSN, env: 'test', reportStateDir: process.env.REPORT_DIR }, logger);
Sentry.captureException(at('tool'));
await Sentry.flush(5000);
`);
    expect(count(sink.places, 'tool')).toBe(1);
    expect(readdirSync(dir)).toEqual(['cli.json']);
  }, 40_000);

  it('ends a failed start with code 1 and exactly one event', async () => {
    const { status, stdout } = await run(`
const { runStart } = await import(process.env.STARTUP_MODULE);
startReporter();
setInterval(() => undefined, 1000); // an open connection, as Redis keeps one
await runStart(logger, async () => { throw at('start'); });
`);
    expect(status).toBe(1);
    expect(sink.places).toEqual(['start']);
    expect(logLines(stdout).map((line) => line.msg)).toContain('Start failed');
  }, 40_000);

  it('still ends a start that fails before Sentry with code 1 and a log line', async () => {
    const { status, stdout } = await run(`
const { runStart } = await import(process.env.STARTUP_MODULE);
setInterval(() => undefined, 1000);
await runStart(logger, async () => { throw at('early'); });
`);
    expect(status).toBe(1);
    expect(sink.places).toEqual([]);
    expect(logLines(stdout).map((line) => line.msg)).toContain('Start failed');
  }, 40_000);
});

/** Alert kinds from real BillingAlerts calls, in this file so the places are our own code. */
describe('payment alert kinds', () => {
  const captured: unknown[] = [];
  const quiet = { error: () => undefined } as never;
  const fakeDb = { $transaction: (work: (tx: unknown) => unknown) => work({}) } as never;
  const alerts = new BillingAlerts(
    fakeDb,
    quiet,
    { capture: (e) => captured.push(e) },
    { name: 'fake' },
    new NotificationLease(fakeDb),
  );

  function refundAlert() {
    alerts.raise('Refund r_1 failed');
  }
  function chargeAlert() {
    alerts.raise('Charge c_1 failed');
  }
  function rebuildPurchase(alert: (message: string) => void) {
    alert('Purchase q_1 rebuilt');
  }

  it('tells apart alerts raised at different places, also inside a transaction', async () => {
    captured.length = 0;
    refundAlert();
    chargeAlert();
    await alerts.transaction(async (_tx, alert) => rebuildPurchase(alert));
    const kinds = captured.map((e) => reportInput(e, e instanceof OperatorAlert).kind);
    expect(kinds).toEqual([
      expect.stringMatching(
        /^alert apps\/api\/test\/unit\/server-report-cap\.test\.ts:refundAlert:\d+$/,
      ),
      expect.stringMatching(
        /^alert apps\/api\/test\/unit\/server-report-cap\.test\.ts:chargeAlert:\d+$/,
      ),
      expect.stringMatching(
        /^alert apps\/api\/test\/unit\/server-report-cap\.test\.ts:rebuildPurchase:\d+$/,
      ),
    ]);

    // A flood of one kind leaves the others their place.
    const gate = createReportGate({
      directory: dir,
      budget: 'api',
      limits: LIMITS.serverReports,
      log: () => undefined,
    });
    const [refund, charge] = captured.map((e) => reportInput(e, true));
    const floods = Array.from({ length: 50 }, () => gate.shouldSend(refund!));
    expect(floods.filter(Boolean)).toHaveLength(1);
    expect(gate.shouldSend(charge!)).toBe(true);
  });

  function settleOrder() {
    alerts.raise('Refund r_2 failed');
    alerts.raise('Payout p_2 missing');
  }

  it('counts two alerts raised in one function as two kinds', () => {
    captured.length = 0;
    settleOrder();
    const [refund, payout] = captured.map((e) => reportInput(e, true));
    expect(refund!.kind).toMatch(/:settleOrder:\d+$/);
    expect(payout!.kind).toMatch(/:settleOrder:\d+$/);
    expect(refund!.kind).not.toBe(payout!.kind);
    // The text is for the drop log only; the kind never carries it.
    expect(refund!.kind).not.toContain('r_2');

    const gate = createReportGate({
      directory: dir,
      budget: 'api',
      limits: LIMITS.serverReports,
      log: () => undefined,
    });
    expect(gate.shouldSend(refund!)).toBe(true);
    expect(gate.shouldSend(payout!)).toBe(true);
  });

  it('keeps ordinary error kinds without a line', () => {
    function failing() {
      return new TypeError('Synthetic failure for ' + EMAIL);
    }
    const { kind } = reportInput(failing(), false);
    expect(kind).toMatch(/^TypeError apps\/api\/test\/unit\/server-report-cap\.test\.ts:failing$/);
  });
});

describe('kinds of errors whose message spans lines', () => {
  // The header of a stack repeats the message, so a frame-like line in it comes first.
  function badValue(address: string) {
    return new TypeError(`bad value ${address}\n    at x (/apps/api/${address}-1:1:1)`);
  }

  it('takes the place from the frames after the message only', () => {
    const one = reportInput(badValue('olena@example.test'), false).kind;
    const two = reportInput(badValue('petro@example.test'), false).kind;
    expect(one).toMatch(/^TypeError apps\/api\/test\/unit\/server-report-cap\.test\.ts:badValue$/);
    expect(two).toBe(one);
  });

  it('gives no place when the message changed after the stack was written', () => {
    const error = badValue('olena@example.test');
    void error.stack;
    error.message = 'bad value';
    expect(reportInput(error, false).kind).toBe('TypeError none');
  });

  function forgedAlert(address: string) {
    return new OperatorAlert(`Refund r_1 failed\n    at x (/apps/api/${address}-1:1:1)`);
  }

  it('keeps an alert message out of its kind, with or without raisedAt', () => {
    const one = reportInput(forgedAlert('olena@example.test'), true).kind;
    expect(one).not.toContain('example');
    expect(reportInput(forgedAlert('petro@example.test'), true).kind).toBe(one);
    // raisedAt comes from an Error without a message; any other header is not ours.
    const forged = new OperatorAlert('m', `Error: x\n    at y (/apps/api/${EMAIL}-1:1:1)`);
    expect(reportInput(forged, true).kind).toBe('alert none');
  });
});

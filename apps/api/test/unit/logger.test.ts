import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, RequestHandler, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { configureApp } from '../../src/bootstrap.js';
import { createLogger, NestPinoLogger } from '../../src/common/logger.js';
import { maskText } from '../../src/common/safe-error.js';
import type { AppConfig } from '../../src/config/env.js';

function capture() {
  let output = '';
  const stream = new Writable({
    write(chunk, _encoding, done) {
      output += String(chunk);
      done();
    },
  });
  return { stream, read: () => output };
}

describe('logger', () => {
  it('masks e-mail addresses quoted in errors and messages', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    const nest = new NestPinoLogger(logger);
    logger.error({ err: new Error('No guest guest.one+tag@example.test') }, 'Unhandled error');
    logger.error(new Error('Mail to guest%40example.test failed'));
    logger.info('Sent to second@example.test');
    nest.warn('Bounce from third@example.test', 'Mailer fourth@example.test');

    expect(read()).not.toMatch(/example\.test/);
    const [first, second] = read()
      .split('\n')
      .map((line) => line && JSON.parse(line));
    expect(first).toMatchObject({ err: { message: 'No guest [address]' } });
    expect(second).toMatchObject({ msg: 'Mail to [address] failed' });
  });

  it('keeps plain error text and handles long input quickly', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    logger.error({ err: new Error('Timeout after retries: a@b') }, 'x');
    const started = performance.now();
    logger.info(`${'a'.repeat(200_000)}%40`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(read()).toContain('Timeout after retries: a@b');
  });

  it('masks several e-mails in one message and keeps ids, paths and package names', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    const stack = [
      'Error: Copy from one@example.test and two%40example.test failed',
      '    at load (/app/node_modules/@nestjs/core/file.js:10:5)',
      '    at run (/app/node_modules/.pnpm/@prisma+client@6.1.0/node_modules/@prisma/client/x.js:2:3)',
    ].join('\n');
    const error = Object.assign(
      new Error('Copy from one@example.test and two%40example.test failed'),
      {
        stack,
      },
    );
    logger.error({ err: error }, 'Unhandled error');
    logger.info('Export 3f2b9c1e-8d4a-4f6b-9c2d-1a2b3c4d5e6f saved to /exports/2026/file.csv');
    logger.info('Installed @nestjs/core@11.0.1 and @wp/core');
    logger.info('Guest list loaded in 12 ms');

    const [first, ...rest] = read()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { msg: string; err?: { message: string; stack: string } });
    expect(read()).not.toMatch(/example\.test/);
    expect(first!.err!.message).toBe('Copy from [address] and [address] failed');
    expect(first!.err!.stack).toContain('node_modules/@nestjs/core/file.js:10:5');
    expect(first!.err!.stack).toContain(
      '@prisma+client@6.1.0/node_modules/@prisma/client/x.js:2:3',
    );
    expect(rest.map((line) => line.msg)).toEqual([
      'Export 3f2b9c1e-8d4a-4f6b-9c2d-1a2b3c4d5e6f saved to /exports/2026/file.csv',
      'Installed @nestjs/core@11.0.1 and @wp/core',
      'Guest list loaded in 12 ms',
    ]);
  });

  it('handles a long text without an e-mail quickly', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    const started = performance.now();
    logger.info(`${'a.b-'.repeat(50_000)} done`);
    logger.info(`${'x'.repeat(100_000)}@${'y'.repeat(100_000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(read()).toContain(' done');
  });

  it('masks the whole address when its local part holds phone digits', () => {
    const cases: [string, string][] = [
      ['ivan.petrenko.0671234567@ukr.net failed', '[address] failed'],
      ['0671234567@gmail.com', '[address]'],
      ['user_123456789@x.com', '[address]'],
      ['ivan.petrenko.0671234567%40ukr.net failed', '[address] failed'],
      ['0671234567%40gmail.com', '[address]'],
      ['user_123456789%40x.com', '[address]'],
      ['Call +380 67 123 45 67, ivan@ukr.net', 'Call [redacted], [address]'],
      ['Call 0671234567 ivan@ukr.net', 'Call [redacted] [address]'],
      ['To guest.one+wedding@example.test now', 'To [address] now'],
      ['Від марія.коваль@пошта.укр', 'Від [address]'],
      ['From Ivan <ivan.0671234567@ukr.net>', 'From Ivan <[address]>'],
      [
        'Copy from /app/node_modules/@nestjs/core@11.0.1',
        'Copy from /app/node_modules/@nestjs/core@11.0.1',
      ],
    ];
    expect(cases.map(([input]) => maskText(input))).toEqual(cases.map(([, output]) => output));

    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    logger.error({ err: new Error('No guest ivan.petrenko.0671234567@ukr.net') }, 'x');
    logger.info('Sent to 0671234567%40gmail.com');
    expect(read()).not.toMatch(/ukr\.net|gmail\.com|ivan|petrenko/);
  });

  it('masks a long run of encoded at signs without backtracking over it', () => {
    const input = 'a%40'.repeat(50_000);
    const before = process.cpuUsage();
    maskText(input);
    const { user, system } = process.cpuUsage(before);
    // Work that grows with the length takes well under a second, backtracking half a minute.
    // CPU time, because a busy runner can pause the process for longer than the work takes.
    expect((user + system) / 1_000_000).toBeLessThan(3);
    expect(maskText(`${input} guest%40example.test`)).not.toContain('example.test');
  });

  it('masks e-mails in errors that pino-http attaches to a request', async () => {
    const { stream, read } = capture();
    const handlers: RequestHandler[] = [];
    const app = {
      disable: () => undefined,
      use: (handler: RequestHandler) => handlers.push(handler),
      useBodyParser: () => undefined,
      setGlobalPrefix: () => undefined,
      useGlobalFilters: () => undefined,
      enableShutdownHooks: () => undefined,
      get: () => ({ capture: () => undefined }),
    };
    configureApp(
      app as unknown as NestExpressApplication,
      { cookieSecure: false } as AppConfig,
      createLogger('info', stream),
    );
    const server = createServer((req, res) => {
      handlers[0]!(req as Request, res as unknown as Response, () => {
        (res as { err?: Error }).err = new Error('Send to guest@example.test failed');
        res.statusCode = 500;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await fetch(`http://127.0.0.1:${port}/api/v1/guests`);
    await new Promise<void>((resolve) => server.close(() => resolve()));

    expect(read()).toContain('"message":"Send to [address] failed"');
    expect(read()).not.toMatch(/example\.test/);
  });
});

import type { ArgumentsHost } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ErrorFilter, toAppError } from '../../src/common/error.filter.js';
import type { Logger } from '../../src/common/logger.js';

// What ioredis rejects with when Redis is at maxmemory under noeviction, once for a plain write
// and once from inside a BullMQ script, as Redis 7 words them.
const FULL = "OOM command not allowed when used memory > 'maxmemory'.";
const FULL_IN_SCRIPT = `${FULL} script: 5ab432e88830d573e2fa33392ffbd4ad25a9b100, on @user_script:589.`;
// Older Redis wraps the refusal inside the error of the script.
const FULL_WRAPPED = `ERR Error running script (call to f_5ab4): @user_script:589: -${FULL}`;

class SimpleError extends Error {}

function reply(error: unknown) {
  const logger = { error: vi.fn() };
  const reporter = { capture: vi.fn() };
  const response = {
    headersSent: false,
    headers: {} as Record<string, string>,
    sent: undefined as { status: number; body: unknown } | undefined,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    status(status: number) {
      return { json: (body: unknown) => (response.sent = { status, body }) };
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ id: 'req-1' }), getResponse: () => response }),
  } as unknown as ArgumentsHost;
  new ErrorFilter(logger as unknown as Logger, reporter).catch(error, host);
  return { logger, reporter, response };
}

describe('a full Redis', () => {
  it.each([FULL, FULL_IN_SCRIPT, FULL_WRAPPED])('is unavailable for 30 seconds: %s', (message) => {
    const error = toAppError(new SimpleError(message));
    expect([error.code, error.status, error.details]).toEqual([
      'unavailable',
      503,
      { retryAfter: 30 },
    ]);
  });

  it('answers 503 with Retry-After, and is still logged and reported as an error', () => {
    const error = new SimpleError(FULL_IN_SCRIPT);
    const { logger, reporter, response } = reply(error);
    expect(response.sent).toEqual({
      status: 503,
      body: {
        error: {
          code: 'unavailable',
          message: 'Busy, try again shortly',
          details: { retryAfter: 30 },
        },
      },
    });
    expect(response.headers['Retry-After']).toBe('30');
    expect(logger.error).toHaveBeenCalledWith({ err: error, reqId: 'req-1' }, 'Unhandled error');
    expect(reporter.capture).toHaveBeenCalledWith(error);
  });

  it('leaves any other Redis failure an internal error', () => {
    const { reporter, response } = reply(new SimpleError('READONLY You cannot write'));
    expect(response.sent?.status).toBe(500);
    expect(reporter.capture).toHaveBeenCalledTimes(1);
    expect(toAppError(new SimpleError('Out of memory in a script')).code).toBe('internal_error');
  });
});

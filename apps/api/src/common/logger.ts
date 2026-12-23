import type { LoggerService } from '@nestjs/common';
import { maskUrl } from '@wp/core/mask';
import { pino, type DestinationStream, type Logger } from 'pino';
import { describeError, stackFrames } from './safe-error.js';

export type { Logger };

const REDACTED = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'req.headers["x-wp-internal"]',
  'req.headers["creem-signature"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.email',
];

/** Keeps method, masked URL and harmless headers; no query, params or peer address. */
export function serializeRequest(req: {
  id?: unknown;
  method?: string;
  url?: string;
  headers?: Record<string, unknown>;
}) {
  const headers = req.headers ?? {};
  const referer = headers.referer;
  return {
    id: req.id,
    method: req.method,
    url: req.url && maskUrl(req.url),
    headers: {
      'user-agent': headers['user-agent'],
      referer: typeof referer === 'string' ? maskUrl(referer) : undefined,
    },
  };
}

export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      redact: { paths: REDACTED, censor: '[redacted]' },
      serializers: {
        req: serializeRequest,
        err: describeError,
      },
    },
    destination,
  );
}

/** Routes framework messages into the structured log. */
export class NestPinoLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  private write(level: 'info' | 'error' | 'warn' | 'debug' | 'trace', args: unknown[]): void {
    const [message, ...rest] = args;
    const context = typeof rest.at(-1) === 'string' ? (rest.pop() as string) : undefined;
    // The framework passes errors and whole stacks around; both repeat the error message.
    const err = message instanceof Error ? message : undefined;
    const extra = rest.map((value) => {
      if (value instanceof Error) return describeError(value);
      return typeof value === 'string' && /\n\s+at /.test(value) ? stackFrames(value) : value;
    });
    this.logger[level](
      { context, err, extra: extra.length ? extra : undefined },
      err ? 'Framework error' : String(message),
    );
  }

  log(...args: unknown[]): void {
    this.write('info', args);
  }
  error(...args: unknown[]): void {
    this.write('error', args);
  }
  warn(...args: unknown[]): void {
    this.write('warn', args);
  }
  debug(...args: unknown[]): void {
    this.write('debug', args);
  }
  verbose(...args: unknown[]): void {
    this.write('trace', args);
  }
}

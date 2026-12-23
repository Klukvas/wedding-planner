import type { LoggerService } from '@nestjs/common';
import { maskUrl } from '@wp/core/mask';
import { pino, stdSerializers, type DestinationStream, type Logger } from 'pino';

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
        err: (error: Error) => {
          const out = stdSerializers.err(error);
          return { ...out, message: maskUrl(out.message), stack: maskUrl(out.stack ?? '') };
        },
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
    this.logger[level]({ context, extra: rest.length ? rest : undefined }, String(message));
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

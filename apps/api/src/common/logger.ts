import type { LoggerService } from '@nestjs/common';
import { maskUrl } from '@wp/core/mask';
import { pino, type DestinationStream, type Logger } from 'pino';
import { describeError, maskText, stackFrames } from './safe-error.js';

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
  ...['phone', 'phoneE164', 'vendorPhone', 'sourcePhone'].flatMap((key) => [
    key,
    `*.${key}`,
    `*.*.${key}`,
    `*.*.*.${key}`,
    `*.*.*.*.${key}`,
  ]),
];

const requestUrl = (value: string) => maskUrl(value.split(/[?#]/, 1)[0]!);

/** Only the referer path is useful for tracing navigation. Other headers can contain private text. */
export function serializeRequest(req: {
  id?: unknown;
  method?: string;
  url?: string;
  headers?: Record<string, unknown>;
}) {
  const referer = req.headers?.referer;
  return {
    id: req.id,
    method: req.method,
    url: req.url && requestUrl(req.url),
    headers: {
      referer: typeof referer === 'string' ? requestUrl(referer) : undefined,
    },
  };
}

export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      hooks: {
        logMethod(args, method, level) {
          if (
            level >= pino.levels.values.error! &&
            args.length > 1 &&
            args.every((arg) => typeof arg === 'string')
          ) {
            return method.call(this, 'Unstructured error');
          }
          // Pino otherwise copies the raw error message into msg before serializing err.
          const [first] = args;
          if (args.length === 1 && first && typeof first === 'object') {
            const error = first instanceof Error ? first : 'err' in first && first.err;
            if (error) return method.call(this, first, describeError(error).message);
          }
          for (const [i, arg] of args.entries()) {
            if (typeof arg === 'string') args[i] = maskText(arg);
          }
          method.apply(this, args);
        },
      },
      redact: { paths: REDACTED, censor: '[redacted]' },
      serializers: {
        req: serializeRequest,
        msg: (message: unknown) => (typeof message === 'string' ? maskText(message) : message),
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
    // Stringified errors lose their type. Every argument may contain the same private row.
    if (level === 'error') {
      const err = args.find((value) => value instanceof Error);
      this.logger.error({ err }, 'Framework error');
      return;
    }
    const context = typeof rest.at(-1) === 'string' ? maskText(rest.pop() as string) : undefined;
    const err = message instanceof Error ? message : undefined;
    const extra = rest.map((value) => {
      if (value instanceof Error) return describeError(value);
      if (typeof value !== 'string') return value;
      return maskText(/\n\s+at /.test(value) ? stackFrames(value) : value);
    });
    this.logger[level](
      { context, err, extra: extra.length ? extra : undefined },
      err ? 'Framework error' : maskText(String(message)),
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

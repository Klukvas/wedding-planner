import { performance } from 'node:perf_hooks';
import { Prisma, type Db } from '@wp/db';
import type { Logger } from '../common/logger.js';
import { logContext } from './log-context.js';

/** Lines per minute and process: a slow database makes every query slow at once. */
export const SLOW_LINES_PER_MINUTE = 20;
const WINDOW_MS = 60_000;

const MODELS: ReadonlySet<string> = new Set(Object.values(Prisma.ModelName));
const OPERATION = /^\$?[A-Za-z]{1,40}$/;
const VERB = /^\s*(select|insert|update|delete|with)\b/i;
const LOCK = /\bfor\s+(?:no\s+key\s+)?update\b|\bpg_advisory/i;
const QUOTED = /"([^"]{1,64})"/g;
const REQ_ID = /^[A-Za-z0-9-]{1,64}$/;
const JOB = /^[A-Za-z0-9._:-]{1,80}$/;

/** Prisma hands the extension a Sql object for a tagged template and for Prisma.sql alike. */
function templateStrings(args: unknown): readonly string[] | undefined {
  const strings = (args as { strings?: unknown } | null | undefined)?.strings;
  if (!Array.isArray(strings) || !strings.every((part) => typeof part === 'string')) {
    return undefined;
  }
  return strings as string[];
}

/**
 * Raw SQL has no model, so the name comes from the template strings only: they are constants of
 * the code, while the values between them may be anything a customer typed.
 */
function rawName(strings: readonly string[] | undefined): string {
  if (!strings) return 'raw';
  const text = strings.join(' ');
  const verb = LOCK.test(text) ? 'lock' : VERB.exec(text)?.[1]?.toLowerCase();
  let model: string | undefined;
  for (const [, identifier] of text.matchAll(QUOTED)) {
    if (MODELS.has(identifier!)) {
      model = identifier;
      break;
    }
  }
  return (verb ?? 'raw') + (model ? `:${model}` : '');
}

export function queryName(model: string | undefined, operation: string, args: unknown): string {
  if (model)
    return MODELS.has(model) && OPERATION.test(operation) ? `${model}.${operation}` : 'unknown';
  if (operation === '$queryRaw' || operation === '$executeRaw')
    return rawName(templateStrings(args));
  // The text of an unsafe call may have values pasted into it, so it is never read.
  if (operation.endsWith('Unsafe')) return 'raw-unsafe';
  return OPERATION.test(operation) ? operation : 'unknown';
}

/** Writes at most SLOW_LINES_PER_MINUTE lines a minute and then one line with the count left out. */
export class SlowQueryLog {
  private windowEnds = 0;
  private written = 0;
  private skipped = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly logger: Logger) {}

  write(query: string, ms: number, failed: boolean): void {
    const now = Date.now();
    if (now >= this.windowEnds) {
      this.flush();
      this.windowEnds = now + WINDOW_MS;
      this.written = 0;
    }
    if (this.written >= SLOW_LINES_PER_MINUTE) {
      this.skipped += 1;
      // Runs only while something waits to be reported and never keeps the process alive.
      this.timer ??= setTimeout(() => this.flush(), this.windowEnds - now).unref();
      return;
    }
    this.written += 1;
    const { reqId, job } = logContext.getStore() ?? {};
    this.logger.warn(
      {
        query,
        ms,
        ...(failed && { failed: true }),
        ...(reqId && REQ_ID.test(reqId) && { reqId }),
        ...(job && JOB.test(job) && { job }),
      },
      'Slow query',
    );
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.skipped === 0) return;
    const skipped = this.skipped;
    this.skipped = 0;
    try {
      this.logger.warn({ skipped }, 'Slow queries left out');
    } catch {
      // Logging must never be the reason a timer or a shutdown fails.
    }
  }
}

interface Operation {
  model?: string;
  operation: string;
  args: unknown;
  query: (args: unknown) => Promise<unknown>;
}

/**
 * The query is started before anything else and exactly once: a batch transaction waits until
 * every element has called it. The result and the error object pass through untouched.
 */
export function measureQueries(log: SlowQueryLog, thresholdMs: number) {
  return async ({ model, operation, args, query }: Operation): Promise<unknown> => {
    const start = performance.now();
    let failed = true;
    try {
      const result = await query(args);
      failed = false;
      return result;
    } finally {
      const ms = performance.now() - start;
      if (ms >= thresholdMs) {
        try {
          log.write(queryName(model, operation, args), Math.round(ms), failed);
        } catch {
          // A broken log line must not turn a finished query into a failed one.
        }
      }
    }
  };
}

const logs = new WeakMap<object, SlowQueryLog>();

/** Threshold 0 keeps the plain client, so the setting can take the extension out entirely. */
export function withSlowQueryLog(db: Db, logger: Logger, thresholdMs: number): Db {
  if (thresholdMs <= 0) return db;
  const log = new SlowQueryLog(logger);
  // Cast at once: the extended client has the same methods, and its full type is costly to build.
  const extended = db.$extends({
    name: 'slow-queries',
    query: { $allOperations: measureQueries(log, thresholdMs) },
  }) as unknown as Db;
  logs.set(extended, log);
  return extended;
}

/** Reports what the limit left out, before the process ends. */
export function flushSlowQueries(db: Db): void {
  logs.get(db)?.flush();
}

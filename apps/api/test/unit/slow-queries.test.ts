import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromRoot } from '@wp/config/paths';
import { Prisma, type Db } from '@wp/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, type Logger } from '../../src/common/logger.js';
import { ConfigError, loadConfig } from '../../src/config/env.js';
import { logContext, requestContext } from '../../src/infra/log-context.js';
import {
  flushSlowQueries,
  measureQueries,
  queryName,
  SLOW_LINES_PER_MINUTE,
  SlowQueryLog,
  withSlowQueryLog,
} from '../../src/infra/slow-queries.js';

const SECRET = 'zz-secret-7f3a';

function capture() {
  const lines: Record<string, unknown>[] = [];
  let text = '';
  const logger = createLogger('info', {
    write: (line: string) => {
      text += line;
      lines.push(JSON.parse(line) as Record<string, unknown>);
    },
  });
  return { logger, lines, text: () => text };
}

const slow =
  <T>(value: T, ms = 30) =>
  () =>
    new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

/**
 * A query extension gets a Sql object for `$queryRaw\`…\`` and `$queryRaw(Prisma.sql\`…\`)` alike;
 * the integration test checks both forms on the real client.
 */
const tagged = (strings: TemplateStringsArray, ...values: unknown[]) =>
  new Prisma.Sql(strings, values);

const FIELDS = ['level', 'time', 'pid', 'hostname', 'msg', 'query', 'ms', 'failed', 'reqId', 'job'];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('query names', () => {
  it('names model queries by model and operation', () => {
    expect(queryName('Guest', 'findMany', { where: { firstName: SECRET } })).toBe('Guest.findMany');
    expect(queryName('NoSuchModel', 'findMany', {})).toBe('unknown');
    expect(queryName('Guest', 'find many', {})).toBe('unknown');
  });

  it('names raw SQL from the template strings, never from values', () => {
    const select = Prisma.sql`SELECT * FROM "Guest" WHERE "firstName" = ${SECRET}`;
    expect(queryName(undefined, '$queryRaw', select)).toBe('select:Guest');
    expect(queryName(undefined, '$queryRaw', select)).toBe('select:Guest');
    const update = Prisma.sql`
      UPDATE "Household" SET "note" = ${'"Guest"'} WHERE id = ${SECRET}`;
    expect(queryName(undefined, '$executeRaw', update)).toBe('update:Household');
    const lock = Prisma.sql`SELECT id FROM "Studio" WHERE id = ${SECRET} FOR NO KEY UPDATE`;
    expect(queryName(undefined, '$queryRaw', lock)).toBe('lock:Studio');
    const advisory = Prisma.sql`SELECT pg_advisory_xact_lock(${1})`;
    expect(queryName(undefined, '$executeRaw', advisory)).toBe('lock');
    const nested = Prisma.sql`WITH x AS (SELECT 1) SELECT * FROM x ${Prisma.sql`JOIN "Wedding" w ON true`}`;
    expect(queryName(undefined, '$queryRaw', nested)).toBe('with:Wedding');
  });

  it('takes a quoted identifier only when it is a model of the schema', () => {
    const tables = Prisma.sql`SELECT "tablename" FROM pg_tables WHERE "schemaname" = ${SECRET}`;
    expect(queryName(undefined, '$queryRaw', tables)).toBe('select');
    const value = Prisma.sql`SELECT ${'"Guest"'}::text AS "zz-secret-ident"`;
    expect(queryName(undefined, '$queryRaw', value)).toBe('select');
    expect(queryName(undefined, '$queryRaw', Prisma.sql`TRUNCATE "Guest"`)).toBe('raw:Guest');
    expect(queryName(undefined, '$queryRaw', tagged`SELECT ${SECRET} AS "Plan"`)).toBe(
      'select:Plan',
    );
    expect(queryName(undefined, '$queryRaw', [])).toBe('raw');
    expect(queryName(undefined, '$queryRaw', { strings: [SECRET, 1] })).toBe('raw');
  });

  it('never reads the text of an unsafe call', () => {
    const args = [`SELECT * FROM "Guest" WHERE "firstName" = '${SECRET}'`];
    expect(queryName(undefined, '$queryRawUnsafe', args)).toBe('raw-unsafe');
    expect(queryName(undefined, '$executeRawUnsafe', args)).toBe('raw-unsafe');
  });
});

describe('measuring', () => {
  it('logs a query at or over the threshold with a whole number of milliseconds', async () => {
    const { logger, lines } = capture();
    const measure = measureQueries(new SlowQueryLog(logger), 20);
    const args = { where: { id: SECRET } };
    await measure({ model: 'Guest', operation: 'findFirst', args, query: async () => null });
    expect(lines).toEqual([]);
    await measure({ model: 'Guest', operation: 'findFirst', args, query: slow(null) });
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toMatchObject({ level: 40, msg: 'Slow query', query: 'Guest.findFirst' });
    expect(Number.isInteger(line!.ms) && (line!.ms as number) >= 20).toBe(true);
    expect(line).not.toHaveProperty('failed');
    expect(Object.keys(line!).every((key) => FIELDS.includes(key))).toBe(true);
  });

  it('passes the result and the very error object through and marks a failure', async () => {
    const { logger, lines } = capture();
    const measure = measureQueries(new SlowQueryLog(logger), 1);
    const result = { rows: [SECRET] };
    const op = { operation: '$queryRaw', args: tagged`SELECT ${SECRET}` };
    await expect(measure({ ...op, query: slow(result, 5) })).resolves.toBe(result);
    const error = new Prisma.PrismaClientKnownRequestError(`value ${SECRET}`, {
      code: 'P2002',
      clientVersion: 'test',
    });
    const failing = () => new Promise((_, reject) => setTimeout(() => reject(error), 5));
    const caught = await measure({ ...op, query: failing }).catch((e: unknown) => e);
    expect(caught).toBe(error);
    expect(lines[1]).toMatchObject({ query: 'select', failed: true });
  });

  it('keeps the outcome of the query when logging fails', async () => {
    const logger = {
      warn: () => {
        throw new Error('log down');
      },
    } as unknown as Logger;
    const measure = measureQueries(new SlowQueryLog(logger), 1);
    const result = { ok: true };
    const op = { model: 'Guest', operation: 'findMany', args: {} };
    await expect(measure({ ...op, query: slow(result, 5) })).resolves.toBe(result);
    const error = new Error('query failed');
    const failing = () => new Promise((_, reject) => setTimeout(() => reject(error), 5));
    await expect(measure({ ...op, query: failing })).rejects.toBe(error);
    const hostile = {
      get strings(): never {
        throw new Error('unreadable');
      },
    };
    const raw = { operation: '$queryRaw', args: hostile };
    await expect(measure({ ...raw, query: slow(result, 5) })).resolves.toBe(result);
  });

  it('adds the number of the request or the job name, and nothing outside them', async () => {
    const { logger, lines } = capture();
    const measure = measureQueries(new SlowQueryLog(logger), 1);
    const op = { model: 'Guest', operation: 'count', args: {}, query: slow(1, 5) };
    await measure(op);
    const reqId = '8c0b5a5e-3f7e-4d55-9c1c-2a2f1f0f4a11';
    await logContext.run({ reqId }, () => measure(op));
    await logContext.run({ job: 'pdf:render' }, () => measure(op));
    await logContext.run({ reqId: `${SECRET} x`, job: `pdf:${SECRET} x` }, () => measure(op));
    expect(lines.map(({ reqId, job }) => ({ reqId, job }))).toEqual([
      { reqId: undefined, job: undefined },
      { reqId, job: undefined },
      { reqId: undefined, job: 'pdf:render' },
      { reqId: undefined, job: undefined },
    ]);
  });

  it('takes the request number only when the request has one', () => {
    const seen: unknown[] = [];
    const next = () => seen.push(logContext.getStore());
    requestContext({ id: 7 }, {}, next);
    requestContext({ id: 'a1' }, {}, next);
    requestContext({}, {}, next);
    requestContext({ id: { toString: () => SECRET } }, {}, next);
    expect(seen).toEqual([{ reqId: '7' }, { reqId: 'a1' }, {}, {}]);
  });

  it('keeps striking values of arguments, parameters, results and errors out of the log', async () => {
    const { logger, text } = capture();
    const measure = measureQueries(new SlowQueryLog(logger), 1);
    await measure({
      model: 'Guest',
      operation: 'findMany',
      args: { where: { firstName: SECRET, note: { contains: `"${SECRET}"` } } },
      query: slow([{ firstName: SECRET }], 5),
    });
    const sql = Prisma.sql`SELECT ${SECRET}::text AS name, ${`"${SECRET}"`} AS "Guest"`;
    await measure({ operation: '$queryRaw', args: sql, query: slow([SECRET], 5) });
    await measure({ operation: '$queryRaw', args: sql, query: slow([SECRET], 5) });
    await measure({
      operation: '$executeRawUnsafe',
      args: [`DELETE FROM "Guest" WHERE id = '${SECRET}'`, SECRET],
      query: () => new Promise((_, reject) => setTimeout(() => reject(new Error(SECRET)), 5)),
    }).catch(() => undefined);
    expect(text()).toContain('Slow query');
    expect(text()).not.toContain('zz-secret');
  });
});

describe('the limit', () => {
  it('writes 20 lines a minute, then one line with the count, with no timer before', () => {
    vi.useFakeTimers();
    const { logger, lines } = capture();
    const log = new SlowQueryLog(logger);
    for (let i = 0; i < SLOW_LINES_PER_MINUTE; i += 1) log.write('Guest.findMany', 600, false);
    expect(lines).toHaveLength(20);
    expect(vi.getTimerCount()).toBe(0);
    for (let i = 0; i < 5; i += 1) log.write('Guest.findMany', 600, false);
    expect(lines).toHaveLength(20);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(59_999);
    expect(lines).toHaveLength(20);
    vi.advanceTimersByTime(1);
    expect(lines.slice(20)).toEqual([
      expect.objectContaining({ msg: 'Slow queries left out', skipped: 5 }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
    // A new minute writes lines again.
    log.write('Guest.findMany', 600, false);
    expect(lines[21]).toMatchObject({ msg: 'Slow query' });
    vi.advanceTimersByTime(120_000);
    expect(lines).toHaveLength(22);
  });

  it('reports what was left out at shutdown', async () => {
    const { logger, lines } = capture();
    let extension: { query: { $allOperations: ReturnType<typeof measureQueries> } } | undefined;
    const db = {
      $extends: (value: typeof extension) => {
        extension = value;
        return {};
      },
    } as unknown as Db;
    const extended = withSlowQueryLog(db, logger, 1);
    const op = { model: 'Guest', operation: 'findMany', args: {}, query: slow(null, 3) };
    for (let i = 0; i < SLOW_LINES_PER_MINUTE + 3; i += 1) {
      await extension!.query.$allOperations(op);
    }
    expect(lines).toHaveLength(20);
    flushSlowQueries(extended);
    expect(lines.at(-1)).toMatchObject({ msg: 'Slow queries left out', skipped: 3 });
    flushSlowQueries(extended);
    expect(lines).toHaveLength(21);
  });

  it('never keeps the process alive with its timer', () => {
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const log = new SlowQueryLog(capture().logger);
    for (let i = 0; i <= SLOW_LINES_PER_MINUTE; i += 1) log.write('raw', 700, false);
    const timer = timeout.mock.results[0]!.value as NodeJS.Timeout;
    expect(timer.hasRef()).toBe(false);
    log.flush();
  });
});

describe('the setting', () => {
  const ms = (value?: string) =>
    loadConfig(value === undefined ? {} : { SLOW_QUERY_MS: value }).slowQueryMs;
  const refused = (value: string) => {
    try {
      loadConfig({ SLOW_QUERY_MS: value });
    } catch (error) {
      return (error as ConfigError).problems;
    }
    return [];
  };

  it('defaults to 500, takes whole milliseconds up to ten minutes, and 0 for off', () => {
    expect([ms(), ms(''), ms('0'), ms('1'), ms('600000')]).toEqual([500, 500, 0, 1, 600_000]);
    for (const value of ['600001', '-1', '2.5', '1e3', '0x10', ' 5', '05', 'off', '1000000']) {
      expect(refused(value), value).toEqual(['SLOW_QUERY_MS']);
    }
  });

  it('leaves the client alone when it is 0', () => {
    const db = { $extends: vi.fn() } as unknown as Db;
    expect(withSlowQueryLog(db, capture().logger, 0)).toBe(db);
    expect(db.$extends).not.toHaveBeenCalled();
    flushSlowQueries(db);
  });
});

describe('raw SQL in the sources', () => {
  // The name of a raw query is read from its template strings, which must stay constants.
  it('has no Prisma.raw and no unsafe raw call', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith('.ts')) files.push(path);
      }
    };
    walk(fromRoot('apps/api/src'));
    expect(files.length).toBeGreaterThan(50);
    const found = files.filter((file) =>
      /\bPrisma\s*\.\s*raw\b|\$(?:query|execute)RawUnsafe\b/.test(readFileSync(file, 'utf8')),
    );
    expect(found).toEqual([]);
  });
});

/**
 * Local defaults shared by the API, the web app, Prisma and scripts. WP_SLOT shifts ports,
 * database name and Redis database so several checkouts run against the same services.
 * Explicit environment variables always win.
 */
type Env = Record<string, string | undefined>;

export function slot(env: Env = process.env): number {
  const value = Number(env.WP_SLOT ?? 0);
  if (!Number.isInteger(value) || value < 0 || value > 7) {
    throw new Error(`WP_SLOT must be an integer from 0 to 7, got "${env.WP_SLOT}"`);
  }
  return value;
}

export const webPort = (env: Env = process.env) => Number(env.WEB_PORT || 3000 + 10 * slot(env));
export const apiPort = (env: Env = process.env) => Number(env.API_PORT || 4000 + 10 * slot(env));
export const webOrigin = (env: Env = process.env) =>
  env.WEB_ORIGIN || `http://localhost:${webPort(env)}`;
export const apiInternalUrl = (env: Env = process.env) =>
  env.API_INTERNAL_URL || `http://127.0.0.1:${apiPort(env)}`;

export const databaseUrl = (env: Env = process.env) =>
  env.DATABASE_URL || `postgresql://wedding:wedding@127.0.0.1:5432/wedding_${slot(env)}`;
export const testDatabaseUrl = (env: Env = process.env) =>
  env.TEST_DATABASE_URL || `postgresql://wedding:wedding@127.0.0.1:5432/wedding_${slot(env)}_test`;

export const redisUrl = (env: Env = process.env) =>
  env.REDIS_URL || `redis://127.0.0.1:6379/${slot(env)}`;
export const testRedisUrl = (env: Env = process.env) =>
  env.TEST_REDIS_URL || `redis://127.0.0.1:6379/${8 + slot(env)}`;

/**
 * Where the error report cap keeps its counts, one small file per budget. Production keeps them
 * on a volume, so a deploy does not hand out a fresh budget. Each test process gets its own
 * directory, so tests never share counts with each other or a real run. The temp directory and
 * the pid are passed in because browser code loads this file too, so it imports no Node module.
 */
export function reportStateDir(env: Env, tmp: string, pid: number): string {
  if (env.REPORT_STATE_DIR) return env.REPORT_STATE_DIR;
  const base = tmp.replace(/\/+$/, '');
  if (env.NODE_ENV === 'production') return '/data/reports';
  if (env.NODE_ENV === 'test') return `${base}/wedding-planner-reports-test-${pid}`;
  return `${base}/wedding-planner-reports`;
}

/**
 * Where the cap keeps its counts when that directory cannot be used (a volume without write
 * access): the temp directory survives a container restart, so a crash loop still shares one
 * count, though a deploy starts afresh. Outside production and tests it is the same directory.
 */
export const reportFallbackDir = (env: Env, tmp: string, pid: number): string =>
  reportStateDir({ NODE_ENV: env.NODE_ENV === 'test' ? 'test' : undefined }, tmp, pid);

export const INTERNAL_IP_HEADER = 'x-wp-client-ip';
export const INTERNAL_AUTH_HEADER = 'x-wp-internal';
export const DEV_INTERNAL_API_SECRET = 'dev-only-internal-api-secret-not-for-production';

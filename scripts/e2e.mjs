// `pnpm e2e [playwright arguments]`: builds or reuses a production build, starts API, worker, web
// and a WebKit server, runs Playwright and stops everything it started.
//
//   WP_SLOT=n        ports, database wedding_<n>_e2e and Redis db n of this run
//   WP_PG_PORT, WP_REDIS_PORT  Postgres and Redis ports (5432, 6379 by default)
//   E2E_REBUILD=1    build even if the sources did not change
//   E2E_WEBKIT=0     run the phone steps in Chromium with the iPhone profile
//   --serve          start the stack and wait instead of running tests
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const state = join(root, 'var/e2e');
const logs = join(state, 'logs');
const slot = Number(process.env.WP_SLOT ?? 0);
if (!Number.isInteger(slot) || slot < 0 || slot > 7) throw new Error('WP_SLOT must be 0 to 7');

const webPort = 3000 + 10 * slot;
const apiPort = 4000 + 10 * slot;
const browserPort = 3900 + 10 * slot + 1;
const database = `wedding_${slot}_e2e`;
const container = `wp-e2e-webkit-${slot}`;
const origin = `http://localhost:${webPort}`;
// Same variables as scripts/dev-services.sh, for a machine where another project holds the defaults.
const pgPort = Number(process.env.WP_PG_PORT ?? 5432);
const redisPort = Number(process.env.WP_REDIS_PORT ?? 6379);

const args = process.argv.slice(2);
const serve = args.includes('--serve');

const log = (message) => console.log(`[e2e] ${message}`);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const listening = (port) =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });

async function until(what, check, timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${command} ${commandArgs.join(' ')} failed`);
}

async function services() {
  if ((await listening(pgPort)) && (await listening(redisPort))) return;
  log('starting local services');
  const docker = spawnSync('bash', ['scripts/dev-services.sh', 'up'], {
    cwd: root,
    stdio: 'inherit',
  });
  if (docker.status !== 0) run('bash', ['scripts/dev-services.sh', 'up', '--native']);
}

function sourceHash() {
  const hash = createHash('sha256');
  const skip = new Set(['node_modules', 'dist', '.next', 'generated', 'test', 'next-env.d.ts']);
  const add = (path) => {
    hash.update(relative(root, path));
    hash.update(readFileSync(path));
  };
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (skip.has(entry.name) || entry.name.endsWith('.tsbuildinfo')) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else add(path);
    }
  };
  for (const dir of ['apps', 'packages', 'config', 'messages']) walk(join(root, dir));
  for (const file of ['package.json', 'pnpm-lock.yaml', 'tsconfig.base.json']) {
    add(join(root, file));
  }
  return hash.digest('hex');
}

function build() {
  const stamp = join(state, 'build.json');
  const buildId = join(root, 'apps/web/.next/BUILD_ID');
  const current = () => ({
    sources: sourceHash(),
    web: existsSync(buildId) ? readFileSync(buildId, 'utf8') : null,
  });
  const outputs = [buildId, join(root, 'apps/api/dist/main.js')];
  if (process.env.E2E_REBUILD !== '1' && existsSync(stamp) && outputs.every(existsSync)) {
    if (readFileSync(stamp, 'utf8') === JSON.stringify(current())) {
      log('reusing the production build');
      return;
    }
  }
  log('building');
  run('pnpm', ['build']);
  writeFileSync(stamp, JSON.stringify(current()));
}

/** A database and a Redis db that belong to this command alone, empty at the start of each run. */
async function freshStores(env) {
  const pg = createRequire(join(root, 'packages/db/package.json'))('pg');
  const admin = new pg.Client({
    connectionString: `postgresql://wedding:wedding@127.0.0.1:${pgPort}/postgres`,
  });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${database}"`);
  } finally {
    await admin.end();
  }
  execFileSync(join(root, 'packages/db/node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: join(root, 'packages/db'),
    env,
    stdio: 'pipe',
  });
  const Redis = createRequire(join(root, 'apps/api/package.json'))('ioredis').Redis;
  const redis = new Redis(env.REDIS_URL);
  await redis.flushdb();
  await redis.quit();
}

const children = [];
let containerStarted = false;

function start(name, command, commandArgs, cwd, env) {
  const file = join(logs, `${name}.log`);
  const out = openSync(file, 'w');
  // Its own process group, so that stopping it also stops whatever it spawned.
  const child = spawn(command, commandArgs, {
    cwd: join(root, cwd),
    env,
    stdio: ['ignore', out, out],
    detached: true,
  });
  children.push(child);
  return { child, file };
}

function alive({ child, file }) {
  if (child.exitCode === null) return true;
  throw new Error(`A server stopped:\n${readFileSync(file, 'utf8').slice(-3000)}`);
}

function stop() {
  for (const child of children.splice(0)) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  if (containerStarted) {
    containerStarted = false;
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
  }
}

/**
 * WebKit runs inside Playwright's own image and the tests drive it over a socket: the browser is
 * not installed on the host. Returns the socket address, or null when that cannot be done.
 */
async function webkitServer() {
  if (process.env.E2E_WEBKIT === '0') return null;
  const version = createRequire(import.meta.url)('@playwright/test/package.json').version;
  const image = `mcr.microsoft.com/playwright:v${version}-noble`;
  try {
    if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
      throw new Error('the Docker daemon does not answer');
    }
    if (spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status !== 0) {
      run('docker', ['pull', image]);
    }
    if (await listening(browserPort)) throw new Error(`port ${browserPort} is taken`);
    const modules = join(root, 'node_modules');
    run(
      'docker',
      [
        'run',
        '--detach',
        '--rm',
        '--init',
        '--network',
        'host',
        '--name',
        container,
        '--volume',
        `${modules}:/nm:ro`,
        image,
        'node',
        `/nm/.pnpm/playwright-core@${version}/node_modules/playwright-core/cli.js`,
        'run-server',
        '--port',
        String(browserPort),
        '--host',
        '127.0.0.1',
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    containerStarted = true;
    await until('the WebKit server', () => listening(browserPort), 60_000);
    return `ws://127.0.0.1:${browserPort}/`;
  } catch (error) {
    log(`WebKit is not available: ${error.message}`);
    return null;
  }
}

async function main() {
  mkdirSync(state, { recursive: true });
  for (const dir of ['logs', 'mail', 'storage']) {
    rmSync(join(state, dir), { recursive: true, force: true });
    mkdirSync(join(state, dir), { recursive: true });
  }
  for (const port of [webPort, apiPort]) {
    if (await listening(port)) throw new Error(`Port ${port} is taken: choose another WP_SLOT`);
  }
  await services();
  build();

  const secret = () => randomBytes(32).toString('hex');
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    DEPLOY_TARGET: 'test',
    WP_SKIP_DOTENV: '1',
    WP_SLOT: String(slot),
    WEB_PORT: String(webPort),
    API_PORT: String(apiPort),
    API_INTERNAL_URL: `http://127.0.0.1:${apiPort}`,
    WEB_ORIGIN: origin,
    DATABASE_URL: `postgresql://wedding:wedding@127.0.0.1:${pgPort}/${database}`,
    REDIS_URL: `redis://127.0.0.1:${redisPort}/${slot}`,
    STORAGE_DRIVER: 'fs',
    STORAGE_DIR: join(state, 'storage'),
    MAIL_DRIVER: 'file',
    MAIL_DIR: join(state, 'mail'),
    PAYMENTS_DRIVER: 'fake',
    LLM_DRIVER: 'fake',
    IMAGE_DRIVER: 'fake',
    ALLOW_FAKE_PROVIDERS: 'true',
    // The stack is reached over plain http on localhost.
    COOKIE_SECURE: 'false',
    APP_SECRET: secret(),
    INVITE_TOKEN_SECRET: secret(),
    INTERNAL_API_SECRET: secret(),
    FAKE_PAYMENTS_SECRET: secret(),
    LOG_LEVEL: 'info',
    // The production image sets no locale; the host's must not change how the server sorts.
    LANG: undefined,
    LC_ALL: undefined,
    LC_COLLATE: undefined,
  };
  await freshStores(env);

  log(`starting API :${apiPort}, worker and web :${webPort}`);
  const api = start('api', 'node', ['dist/main.js'], 'apps/api', env);
  await until('the API', async () => alive(api) && (await listening(apiPort)));
  // The API seeds the plans before it listens, so the worker finds them.
  const worker = start('worker', 'node', ['dist/worker.js'], 'apps/api', env);
  const web = start('web', 'node', ['scripts/next.mjs', 'start'], 'apps/web', env);
  await until('the worker', () => {
    alive(worker);
    return readFileSync(worker.file, 'utf8').includes('Worker is running');
  });
  await until('the web server', async () => {
    alive(web);
    return fetch(`${origin}/api/v1/health`).then(
      (response) => response.ok,
      () => false,
    );
  });

  const socket = await webkitServer();
  const phone = socket ? 'WebKit (container)' : 'Chromium with the iPhone profile (NOT WebKit)';
  log(`phone browser: ${phone}`);

  if (serve) {
    log(`serving ${origin}${socket ? `, WebKit at ${socket}` : ''}; Ctrl+C stops`);
    await new Promise(() => {});
  }

  const tests = spawn(join(root, 'node_modules/.bin/playwright'), ['test', ...args], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      E2E_BASE_URL: origin,
      E2E_STATE_DIR: state,
      E2E_WEBKIT_WS: socket ?? '',
    },
  });
  const code = await new Promise((resolve) => tests.on('exit', (status) => resolve(status ?? 1)));
  log(`phone steps ran in ${phone}`);
  return code;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stop();
    process.exit(130);
  });
}

const started = Date.now();
try {
  process.exitCode = await main();
} catch (error) {
  console.error(`[e2e] ${error.message}`);
  process.exitCode = 1;
} finally {
  stop();
  log(`total ${Math.round((Date.now() - started) / 1000)} s`);
}

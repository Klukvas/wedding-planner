// The measured Compose stack and the meter that reads its cgroups, shared by the measuring scripts.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const option = (name, fallback) =>
  process.argv.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback;
/** A whole number given as --name=N, or the fallback. */
export const count = (name, fallback) => {
  const value = Number(option(name, fallback));
  assert.ok(Number.isFinite(value) && value >= 0, '--' + name + ' must be a number');
  return value;
};
export const scenario = option('scenario', 'launch');
assert.ok(['launch', 'uploads', 'load'].includes(scenario), 'Unknown --scenario');
const isolated = scenario !== 'launch';
export const project = isolated ? 'wp-hard-qa' : 'wp-launch-5-mem';
export const [httpPort, httpsPort] = isolated ? [18086, 18446] : [18085, 18445];
export const origin = 'https://localhost:' + httpsPort;
// A client inside the stack's network reaches the API and the mailbox without Caddy and web.
export const apiBase = process.env.MEASURE_API ?? origin;
export const mailBase = process.env.MEASURE_MAIL ?? origin;
// Images of another build, such as the code before a change, under a tag of their own.
export const tag = option('tag', 'measure');
export const source = option('source', null);
export const baseline = process.argv.includes('--baseline');
const projectLabel = 'com.docker.compose.project=' + project;
export const run = promisify(execFile);
export const docker = async (...args) => (await run('docker', args)).stdout.trim();
export const root = () => source ?? (baseline ? dirname(process.env.ENV_FILE) : process.cwd());
export const compose = (...args) =>
  docker(
    'compose',
    '--env-file',
    process.env.ENV_FILE,
    '-p',
    project,
    '-f',
    join(root(), 'docker-compose.prod.yml'),
    '-f',
    join(root(), 'docker-compose.test.yml'),
    ...args,
  );
export const secret = () => randomBytes(32).toString('hex');
export const apiRequire = createRequire(new URL('../../apps/api/package.json', import.meta.url));
export const mib = (n) => Math.ceil(n / 1048576);

export async function settings(dir) {
  const password = secret();
  process.env.ENV_FILE = join(dir, 'settings');
  await writeFile(
    process.env.ENV_FILE,
    `COMPOSE_PROJECT_NAME=${project}
COMPOSE_EXTRA_FILE=docker-compose.test.yml
IMAGE_PREFIX=${project}
IMAGE_TAG=${tag}
SITE_ADDRESS=localhost
WEB_ORIGIN=${origin}
HTTP_PORT=${httpPort}
HTTPS_PORT=${httpsPort}
CADDY_TLS="tls internal"
CADDY_ISSUER=internal
POSTGRES_PASSWORD=${secret()}
APP_SECRET=${secret()}
INVITE_TOKEN_SECRET=${secret()}
INTERNAL_API_SECRET=${secret()}
FAKE_PAYMENTS_SECRET=${secret()}
PAYMENTS_DRIVER=fake
STORAGE_DRIVER=fs
ALLOW_FAKE_PROVIDERS=true
MAIL_DRIVER=smtp
SMTP_URL=smtp://mailpit:1025
MAIL_FROM="Wedding Planner <no-reply@launch.test>"
SUPPORT_EMAIL=support@launch.test
GATE_USER=test
GATE_PASSWORD=${password}
GATE_BASIC=${Buffer.from('test:' + password).toString('base64')}
BACKUP_DIR=${dir}/backups
RELEASE_DIR=${dir}
SMOKE_CACERT=${dir}/ca.crt
`,
    { mode: 0o600 },
  );
  // The backup runs the worker image of the release named here.
  await writeFile(join(dir, 'current'), tag + '\n');
  // macOS lacks flock(1). The inherited descriptor holds the lock in the calling shell.
  if (process.platform === 'darwin') {
    await writeFile(
      join(dir, 'flock'),
      `#!/usr/bin/env python3
import fcntl, sys
op = fcntl.LOCK_SH if '-s' in sys.argv else fcntl.LOCK_EX
fcntl.flock(int(sys.argv[-1]), op | (fcntl.LOCK_NB if '-n' in sys.argv else 0))
`,
      { mode: 0o700 },
    );
  }
}

// The backup starts its own Compose process. Give both processes the same uncapped files.
export async function withoutLimits(dir) {
  for (const name of ['docker-compose.prod.yml', 'docker-compose.test.yml']) {
    const text = await readFile(name, 'utf8');
    await writeFile(join(dir, name), text.replace(/^ +mem(?:swap)?_limit:.*$/gm, ''));
  }
  for (const name of [
    'deploy/Caddyfile.test',
    'scripts/deploy/lib.sh',
    'scripts/deploy/production-env.sh',
    'scripts/backup/backup.sh',
  ]) {
    await mkdir(join(dir, dirname(name)), { recursive: true });
    await copyFile(name, join(dir, name));
  }
}

export async function preflight() {
  for (const port of [httpPort, httpsPort]) {
    const server = createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, resolve));
    server.close();
  }
  for (const kind of ['container', 'volume', 'network']) {
    assert.equal(
      await docker(
        kind,
        'ls',
        ...(kind === 'container' ? ['-a'] : []),
        '-q',
        '--filter',
        'label=' + projectLabel,
      ),
      '',
      project + ' already exists',
    );
  }
}

// A read-only observer outside the measured stack. No Docker socket in the container.
// Follow only IDs announced by this project's events, including short-lived Compose runs.
function observer() {
  const fs = process.getBuiltinModule('node:fs');
  const ids = new Map();
  process
    .getBuiltinModule('node:readline')
    .createInterface({ input: process.stdin })
    .on('line', (line) => {
      const [name, id] = line.split(' ');
      ids.set(name, id);
    })
    .on('close', () => process.exit());
  const table = (text) =>
    Object.fromEntries(
      text
        .trim()
        .split('\n')
        .map((s) => s.split(' ')),
    );
  setInterval(() => {
    const sample = {};
    for (const [name, id] of ids) {
      const read = (key) =>
        fs.readFileSync('/sys/fs/cgroup/docker/' + id + '/memory.' + key, 'utf8');
      try {
        const events = table(read('events'));
        const stat = table(read('stat'));
        sample[name] = [
          +read('current'),
          +read('peak'),
          +read('swap.current'),
          +events.oom,
          +events.oom_kill,
          read('max').trim(),
          read('swap.max').trim(),
          +events.max,
          +stat.anon,
          +stat.sock,
          +stat.file,
        ];
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENODEV') throw error;
      }
    }
    console.log(JSON.stringify(sample));
  }, 200);
}

function checkBudget(peaks, phases, limits) {
  const reserve = 640;
  const permanent = ['api', 'worker', 'web', 'postgres', 'redis', 'caddy'];
  const ceiling = (name) => Number(limits[name][0]) / 1048576;
  for (const [name, peak] of Object.entries(peaks)) {
    assert.ok(peak * 1.25 <= ceiling(name), name + ' needs more headroom at ' + peak + ' MiB');
  }
  const total = permanent.reduce((sum, name) => sum + ceiling(name), reserve);
  assert.ok(total <= 4096, 'Production ceilings and reserve exceed 4 GiB');
  const simultaneous = Math.max(...Object.values(phases).map((row) => row.sum));
  assert.ok((simultaneous + reserve) * 1048576 <= 4e9, 'Run and reserve exceed 4 GB');
}

/** Highest readings of one phase per container, in MiB, with the starts and OOM events seen. */
function phaseDetail(detail, name, values) {
  const [current, peak, , , , , , , anon, sock, file] = values;
  const row = (detail[name] ??= { current: 0, peak: 0, anon: 0, sock: 0, file: 0 });
  row.current = Math.max(row.current, mib(current));
  row.peak = Math.max(row.peak, mib(peak));
  row.anon = Math.max(row.anon, mib(anon));
  row.sock = Math.max(row.sock, mib(sock));
  row.file = Math.max(row.file, mib(file));
}

function serviceName(attrs) {
  const service = attrs['com.docker.compose.service'];
  if (attrs['com.docker.compose.oneoff'] !== 'True') return service;
  return service === 'worker' ? 'backup' : 'update';
}

function startObserver() {
  return spawn(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '--name',
      project + '-observer',
      '--network=none',
      '--no-healthcheck',
      '--label',
      'com.docker.compose.project=' + project + '-observer',
      '--cgroupns=host',
      project + '-api:' + tag,
      'node',
      '-e',
      '(' + observer.toString() + ')()',
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
}

function containerEvents() {
  return spawn('docker', [
    'events',
    '--filter',
    'type=container',
    '--filter',
    'label=' + projectLabel,
    '--filter',
    'event=start',
    '--filter',
    'event=oom',
    '--format',
    '{{json .}}',
  ]);
}

export function monitor() {
  const peaks = {},
    phases = {},
    details = {},
    stats = {},
    limits = {},
    maxEvents = {},
    starts = {},
    happenings = {};
  let phase = 'cold',
    swap = 0,
    oom = 0;
  const probe = startObserver();
  const events = containerEvents();
  const streams = [];
  const count = (name, kind) => {
    const row = ((happenings[phase] ??= {})[name] ??= { starts: 0, oom: 0 });
    row[kind]++;
  };
  createInterface({ input: events.stdout }).on('line', (line) => {
    const {
      Action,
      Actor: { ID, Attributes: attrs },
    } = JSON.parse(line);
    const name = serviceName(attrs);
    if (Action === 'oom') {
      oom++;
      count(name, 'oom');
      return;
    }
    count(name, 'starts');
    starts[name] = (starts[name] ?? 0) + 1;
    probe.stdin.write(name + ' ' + ID + '\n');
    // A restarted container keeps its ID; one stats stream per container is enough.
    if (starts[name] > 1) return;
    const stream = spawn('docker', ['stats', '--format', '{{.CPUPerc}} {{.MemUsage}}', ID]);
    streams.push(stream);
    createInterface({ input: stream.stdout }).on('line', (text) => {
      const match = text.match(/([\d.]+)% ([\d.]+)([kMG]iB)/);
      if (!match) return;
      const row = (stats[name] ??= { cpu: 0, memory: 0 });
      row.cpu = Math.max(row.cpu, +match[1]);
      row.memory = Math.max(
        row.memory,
        Math.ceil(+match[2] * { kiB: 1 / 1024, MiB: 1, GiB: 1024 }[match[3]]),
      );
    });
  });
  createInterface({ input: probe.stdout }).on('line', (line) => {
    const row = (phases[phase] ??= { sum: 0 });
    const detail = (details[phase] ??= {});
    let sum = 0;
    for (const [name, values] of Object.entries(JSON.parse(line))) {
      const [current, peak, used, out, kills, memory, swapMax, hits] = values;
      maxEvents[name] = Math.max(maxEvents[name] ?? 0, hits);
      limits[name] = [memory, swapMax];
      peaks[name] = Math.max(peaks[name] ?? 0, mib(peak));
      row[name] = Math.max(row[name] ?? 0, mib(current));
      phaseDetail(detail, name, values);
      swap = Math.max(swap, used);
      oom = Math.max(oom, out, kills);
      sum += current;
    }
    row.sum = Math.max(row.sum, mib(sum));
  });
  return {
    limits,
    /** Readings of one phase so far: memory per container and what happened to it. */
    phase: (name) => ({ memory: details[name] ?? {}, events: happenings[name] ?? {} }),
    mark(name) {
      if (details[phase]) console.log('summary ' + phase + ' ' + JSON.stringify(this.phase(phase)));
      phase = name;
      console.log(new Date().toISOString(), name);
    },
    stop(complete) {
      if (details[phase]) console.log('summary ' + phase + ' ' + JSON.stringify(this.phase(phase)));
      events.kill();
      probe.stdin.end();
      for (const stream of streams) stream.kill();
      console.log(JSON.stringify({ phases, peaks, swap, oom, starts, stats, limits, maxEvents }));
      if (!complete) return;
      assert.equal(oom, 0);
      assert.deepEqual(limits.backup, limits.worker);
      assert.deepEqual(limits.update, limits.migrate);
      for (const name of [
        'api',
        'worker',
        'web',
        'postgres',
        'redis',
        'caddy',
        'mailpit',
        'migrate',
        'backup',
        'update',
      ]) {
        assert.ok(peaks[name] > 0, 'Missing peak for ' + name);
        assert.equal(starts[name], 1, name + ' start count');
      }
      if (!baseline) checkBudget(peaks, phases, limits);
    },
  };
}

export const workloadArgs = (...extra) => [
  '--import',
  'tsx',
  process.argv[1],
  'workload',
  ...process.argv.slice(2),
  ...extra,
];
export const workloadEnv = (dir, ca) => ({
  ...process.env,
  NODE_EXTRA_CA_CERTS: ca,
  PATH: dir + ':' + process.env.PATH,
});

/** Runs a client; its "phase" lines move the meter, everything else is printed. */
export async function runWorkload(meter, command, args, env) {
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (line.startsWith('phase ')) meter?.mark(line.slice(6));
    else console.log(line);
  });
  assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0);
}

export async function containers() {
  const ids = (await compose('ps', '-aq')).split('\n');
  return docker(
    'inspect',
    '--format',
    '{{index .Config.Labels "com.docker.compose.service"}} restarts={{.RestartCount}} oomKilled={{.State.OOMKilled}} status={{.State.Status}}',
    ...ids,
  );
}

/**
 * A client in a container on the stack's network, outside the measured project. The API image
 * has Node, Sharp and ExcelJS. Its address differs from the host's, as a second visitor's would.
 */
export function networkClient(script, args, env = {}) {
  const extra = Object.entries(env).flatMap(([key, value]) => ['-e', key + '=' + value]);
  const ca = process.env.NODE_EXTRA_CA_CERTS;
  return [
    'run',
    '--rm',
    '--network',
    project + '_default',
    '--label',
    'com.docker.compose.project=' + project + '-client',
    '-e',
    'ENV_FILE=/run/settings',
    ...extra,
    ...(ca ? ['-e', 'NODE_EXTRA_CA_CERTS=/run/ca.crt', '-v', ca + ':/run/ca.crt:ro'] : []),
    '-v',
    process.env.ENV_FILE + ':/run/settings:ro',
    '-v',
    fileURLToPath(new URL('.', import.meta.url)) + ':/app/scripts/measure:ro',
    project + '-api:' + tag,
    'node',
    'scripts/measure/' + script,
    ...args,
  ];
}

const LONG_RUNNING = ['redis', 'api', 'worker', 'web', 'caddy'];

async function healthy(service) {
  const name = project + '-' + service + '-1';
  return (await docker('inspect', '--format', '{{.State.Health.Status}}', name)) === 'healthy';
}

/**
 * Restarts the services a load can reach and waits until each is healthy again. Returns those
 * that are not, so that a case run on them can say so.
 */
export async function restartStack() {
  await compose('restart', '--timeout', '10', ...LONG_RUNNING);
  let sick = LONG_RUNNING;
  for (let i = 0; i < 180 && sick.length; i++) {
    const states = await Promise.all(
      LONG_RUNNING.map((service) => healthy(service).catch(() => false)),
    );
    sick = LONG_RUNNING.filter((_, j) => !states[j]);
    if (sick.length) await delay(1000);
  }
  return sick;
}

/** Restart count and OOM flag of each long-running container, as Docker keeps them. */
export async function restartCounts() {
  const names = LONG_RUNNING.map((service) => project + '-' + service + '-1');
  const lines = await docker(
    'inspect',
    '--format',
    '{{index .Config.Labels "com.docker.compose.service"}} {{.RestartCount}} {{.State.OOMKilled}}',
    ...names,
  );
  return Object.fromEntries(
    lines.split('\n').map((line) => {
      const [service, restarts, killed] = line.split(' ');
      return [service, { restarts: +restarts, oomKilled: killed === 'true' }];
    }),
  );
}

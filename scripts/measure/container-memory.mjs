// From the repository root, after building the four images (see launch-memory.md):
//   WP_SKIP_DOTENV=1 pnpm exec tsx scripts/measure/container-memory.mjs
// --scenario=uploads runs the parallel upload and large body checks in a stack of its own.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const option = (name, fallback) =>
  process.argv.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback;
const uploadScenario = option('scenario', 'launch') === 'uploads';
const project = uploadScenario ? 'wp-hard-qa' : 'wp-launch-5-mem';
const [httpPort, httpsPort] = uploadScenario ? [18086, 18446] : [18085, 18445];
const origin = 'https://localhost:' + httpsPort;
// A client inside the stack's network reaches the API and the mailbox without Caddy and web.
const apiBase = process.env.MEASURE_API ?? origin;
const mailBase = process.env.MEASURE_MAIL ?? origin;
// Images of another build, such as the code before a change, under a tag of their own.
const tag = option('tag', 'measure');
const source = option('source', null);
const projectLabel = 'com.docker.compose.project=' + project;
const run = promisify(execFile);
const docker = async (...args) => (await run('docker', args)).stdout.trim();
const baseline = process.argv.includes('--baseline');
const root = () => source ?? (baseline ? dirname(process.env.ENV_FILE) : process.cwd());
const compose = (...args) =>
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
const secret = () => randomBytes(32).toString('hex');
const apiRequire = createRequire(new URL('../../apps/api/package.json', import.meta.url));

async function settings(dir) {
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
  await writeFile(join(dir, 'current'), 'measure\n');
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
async function withoutLimits(dir) {
  for (const name of ['docker-compose.prod.yml', 'docker-compose.test.yml']) {
    const source = await readFile(name, 'utf8');
    await writeFile(join(dir, name), source.replace(/^ +mem(?:swap)?_limit:.*$/gm, ''));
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

async function preflight() {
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
  setInterval(() => {
    const sample = {};
    for (const [name, id] of ids) {
      const read = (key) =>
        fs.readFileSync('/sys/fs/cgroup/docker/' + id + '/memory.' + key, 'utf8');
      try {
        const events = Object.fromEntries(
          read('events')
            .trim()
            .split('\n')
            .map((s) => s.split(' ')),
        );
        sample[name] = [
          +read('current'),
          +read('peak'),
          +read('swap.current'),
          +events.oom,
          +events.oom_kill,
          read('max').trim(),
          read('swap.max').trim(),
          +events.max,
        ];
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENODEV') throw error;
      }
    }
    console.log(JSON.stringify(sample));
  }, 200);
}

const mib = (n) => Math.ceil(n / 1048576);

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

function monitor() {
  const peaks = {},
    phases = {},
    stats = {},
    limits = {},
    maxEvents = {},
    starts = {};
  let phase = 'cold',
    swap = 0,
    oom = 0;
  const probe = spawn(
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
  const events = spawn('docker', [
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
  const streams = [];
  createInterface({ input: events.stdout }).on('line', (line) => {
    const {
      Action,
      Actor: { ID, Attributes: attrs },
    } = JSON.parse(line);
    if (Action === 'oom') {
      oom++;
      return;
    }
    const service = attrs['com.docker.compose.service'];
    const name =
      attrs['com.docker.compose.oneoff'] === 'True'
        ? service === 'worker'
          ? 'backup'
          : 'update'
        : service;
    starts[name] = (starts[name] ?? 0) + 1;
    probe.stdin.write(name + ' ' + ID + '\n');
    const stream = spawn('docker', ['stats', '--format', '{{.CPUPerc}} {{.MemUsage}}', ID]);
    streams.push(stream);
    createInterface({ input: stream.stdout }).on('line', (line) => {
      const match = line.match(/([\d.]+)% ([\d.]+)([kMG]iB)/);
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
    let sum = 0;
    for (const [name, values] of Object.entries(JSON.parse(line))) {
      const [current, peak, used, out, kills, memory, swapMax, hits] = values;
      maxEvents[name] = Math.max(maxEvents[name] ?? 0, hits);
      limits[name] = [memory, swapMax];
      peaks[name] = Math.max(peaks[name] ?? 0, mib(peak));
      row[name] = Math.max(row[name] ?? 0, mib(current));
      swap = Math.max(swap, used);
      oom = Math.max(oom, out, kills);
      sum += current;
    }
    row.sum = Math.max(row.sum, mib(sum));
  });
  return {
    limits,
    mark(name) {
      phase = name;
      console.log(new Date().toISOString(), name);
    },
    stop(complete) {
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

async function measure(dir) {
  const meter = monitor();
  let complete = false;
  try {
    await delay(500);
    meter.mark('cold');
    await compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '180');
    const ca = join(dir, 'ca.crt');
    await docker('cp', project + '-caddy-1:/data/caddy/pki/authorities/local/root.crt', ca);
    meter.mark('settle');
    await delay(300000);
    meter.mark('idle');
    await delay(3000);
    await runWorkload(meter, process.execPath, workloadArgs(), workloadEnv(dir, ca));
    meter.mark('update');
    await compose('run', '--rm', '-T', '--no-deps', 'migrate');
    meter.mark('smoke');
    console.log((await run('bash', ['scripts/smoke/smoke.sh'])).stdout);
    const ids = (await compose('ps', '-aq')).split('\n');
    const inspected = await docker(
      'inspect',
      '--format',
      '{{index .Config.Labels "com.docker.compose.service"}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.RestartCount}} {{.State.OOMKilled}} {{.State.ExitCode}}',
      ...ids,
    );
    console.log(inspected);
    assert.equal(ids.length, 8);
    for (const line of inspected.split('\n')) {
      assert.match(line, / 0 false 0$/);
      const [service, memory, swap] = line.split(' ');
      const maximum = baseline ? 'max' : memory;
      assert.deepEqual(meter.limits[service], [maximum, maximum]);
      assert.equal(+memory === 0, baseline);
      assert.equal(+swap, 2 * memory);
    }
    complete = true;
  } finally {
    meter.stop(complete);
  }
}

const workloadArgs = () => [
  '--import',
  'tsx',
  process.argv[1],
  'workload',
  ...process.argv.slice(2),
];
const workloadEnv = (dir, ca) => ({
  ...process.env,
  NODE_EXTRA_CA_CERTS: ca,
  PATH: dir + ':' + process.env.PATH,
});

async function runWorkload(meter, command, args, env) {
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (line.startsWith('phase ')) meter.mark(line.slice(6));
    else console.log(line);
  });
  assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0);
}

async function containers() {
  const ids = (await compose('ps', '-aq')).split('\n');
  return docker(
    'inspect',
    '--format',
    '{{index .Config.Labels "com.docker.compose.service"}} restarts={{.RestartCount}} oomKilled={{.State.OOMKilled}} status={{.State.Status}}',
    ...ids,
  );
}

/** The API image has Node, Sharp and ExcelJS; the client is not part of the measured project. */
function directClient() {
  return [
    'run',
    '--rm',
    '--network',
    project + '_default',
    '--label',
    'com.docker.compose.project=' + project + '-client',
    '-e',
    'MEASURE_API=http://api:4000',
    '-e',
    'MEASURE_MAIL=http://mailpit:8025',
    '-e',
    'ENV_FILE=/run/settings',
    '-v',
    process.env.ENV_FILE + ':/run/settings:ro',
    '-v',
    join(process.cwd(), 'scripts/measure') + ':/app/scripts/measure:ro',
    project + '-api:' + tag,
    'node',
    'scripts/measure/container-memory.mjs',
    'workload',
    ...process.argv.slice(2),
  ];
}

/** One run: no settle period and no budget check, only what the uploads do to api and web. */
async function measureUploads(dir) {
  const meter = monitor();
  try {
    await delay(500);
    meter.mark('cold');
    await compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '180');
    const ca = join(dir, 'ca.crt');
    await docker('cp', project + '-caddy-1:/data/caddy/pki/authorities/local/root.crt', ca);
    meter.mark('idle');
    await delay(20000);
    // First straight to the API, which shows its own bound, then the way browsers come.
    await runWorkload(meter, 'docker', directClient(), process.env);
    console.log(await containers());
    await runWorkload(meter, process.execPath, workloadArgs(), workloadEnv(dir, ca));
    console.log(await containers());
  } finally {
    meter.stop(false);
  }
}

async function main() {
  // Keep the host's provider, backup and project settings out of all subprocesses.
  for (const key of Object.keys(process.env)) {
    if (!['PATH', 'HOME', 'TMPDIR', 'WP_SLOT', 'RUNS'].includes(key)) delete process.env[key];
  }
  process.env.WP_SKIP_DOTENV = '1';
  const build = process.argv.includes('--build');
  assert.ok(!(build && baseline));
  const runs = Number(process.env.RUNS ?? (uploadScenario ? 1 : 3));
  assert.ok(Number.isInteger(runs) && runs > 0);
  for (let i = 1; i <= runs; i++) {
    await preflight();
    const dir = await mkdtemp(join(tmpdir(), project + '-'));
    try {
      await settings(dir);
      if (build) {
        const { stdout } = await run('df', ['-Pk', '/']);
        assert.ok(
          Number(stdout.trim().split('\n').pop().split(/\s+/)[3]) >= 15 * 1024 * 1024,
          'Need 15 GiB free',
        );
        process.env.BUILDX_CONFIG = join(dir, 'buildx');
        await compose('build', ...option('services', '').split(',').filter(Boolean));
        return;
      }
      if (baseline) await withoutLimits(dir);
      try {
        await (uploadScenario ? measureUploads(dir) : measure(dir));
      } finally {
        await compose('down', '-v', '--timeout', '10');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

function client() {
  const cookies = new Map();
  async function request(method, path, data, { raw = false } = {}) {
    const headers = { origin, cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') };
    for (const [key, value] of cookies) {
      if (key.endsWith('wp_csrf') || key.includes('wp_gc_')) headers['x-csrf-token'] = value;
    }
    let body = data;
    if (data && !(data instanceof FormData)) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(data);
    }
    const base = path.startsWith('/api/') ? apiBase : origin;
    const response = await fetch(base + path, { method, headers, body, redirect: 'error' });
    if (raw) return response;
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error([method, path.split('?')[0], response.status, error?.error?.code].join(' '));
    }
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    return response;
  }
  async function api(method, path, data) {
    const text = await (await request(method, '/api/v1' + path, data)).text();
    return text ? JSON.parse(text) : null;
  }
  async function send(method, path) {
    const result = await request(method, '/api/v1' + path);
    return { body: () => result.bytes() };
  }
  /** The status and error code, whatever they are. */
  async function attempt(method, path, data) {
    const response = await request(method, '/api/v1' + path, data, { raw: true });
    const reply = await response.json().catch(() => null);
    return reply?.error?.code ? response.status + ' ' + reply.error.code : String(response.status);
  }
  return { api, send, request, attempt };
}

async function verify(email, api) {
  const basic = (await readFile(process.env.ENV_FILE, 'utf8')).match(/^GATE_BASIC=(.+)$/m)[1];
  async function mail(path) {
    const response = await fetch(mailBase + '/mail/api/v1/' + path, {
      headers: { authorization: 'Basic ' + basic },
    });
    assert.equal(response.status, 200, 'Mailpit');
    return response.json();
  }
  for (let i = 0; i < 60; i++) {
    const { messages } = await mail('messages');
    const found = messages.find((m) => m.To.some((to) => to.Address === email));
    if (found) {
      const message = await mail('message/' + found.ID);
      const token = (message.Text + ' ' + message.HTML).match(/verify\?token=([\w-]+)/)?.[1];
      assert.ok(token, 'Missing verification link');
      return api('POST', '/auth/verify', { token });
    }
    await delay(500);
  }
  throw new Error('Verification did not reach Mailpit');
}

async function prepareWedding(prepare) {
  const account = client();
  const { api } = account;
  const email = 'measure-' + secret().slice(0, 12) + '@example.test';
  await api('POST', '/auth/register', { email, password: secret(), name: 'Олена', locale: 'uk' });
  await verify(email, api);
  let household;
  const wedding = await prepare({
    async checkout(id) {
      const { url } = await api('POST', '/weddings/' + id + '/billing/checkout', {});
      await api('POST', '/billing/fake/checkouts/' + url.split('/').pop() + '/complete');
    },
    async api(method, path, data) {
      const result = await api(method, path, data);
      if (path.endsWith('/households')) household ??= result.id;
      return result;
    },
  });
  const { url } = await api('POST', wedding.base + '/households/' + household + '/invite-link');
  const visitor = client();
  const { publicId } = await visitor.api('POST', '/public/guest-sessions', {
    token: url.split('/').pop(),
  });
  return { account, wedding, visitor, publicId };
}

async function readAndReply({ visitor, publicId, account, wedding }) {
  const guest = '/guest/' + publicId;
  const view = await visitor.api('GET', guest);
  const responses = view.events.map((e) => ({ eventId: e.id, status: 'attending' }));
  const result = await visitor.api('PUT', guest + '/rsvp', {
    householdPublicId: view.householdPublicId,
    householdVersion: view.householdVersion,
    idempotencyKey: secret(),
    locale: 'uk',
    guests: view.guests.map((g) => ({ guestId: g.id, responses })),
  });
  assert.ok(result.respondedAt);
  for (let i = 0; i < 3; i++) {
    await Promise.all(
      [
        [visitor, '/g/' + publicId],
        [visitor, '/uk'],
        [account, '/app/w/' + wedding.base.split('/').pop() + '/overview'],
      ].map(async ([user, path]) => {
        const response = await user.request('GET', path);
        assert.ok((await response.text()).length > 1000);
      }),
    );
  }
}

// Correlated grain gives the encoders detail while keeping lossless PNG below 10 MiB.
function grainPixels(width, height) {
  const pixels = Buffer.alloc(width * height * 3);
  let seed = 5;
  for (let i = 0; i < pixels.length; i += 3) {
    const x = (i / 3) % width,
      y = Math.floor(i / 3 / width);
    if (x % 4 === 0) seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const grain = seed >>> 26;
    pixels[i] = (x >> 3) + y + grain;
    pixels[i + 1] = (y >> 3) + (x >> 2) + grain;
    pixels[i + 2] = ((x ^ y) + grain) & 255;
  }
  return pixels;
}

async function pictures(sharp) {
  const width = 4000,
    height = 3000;
  const pixels = grainPixels(width, height);
  const image = () => sharp(pixels, { raw: { width, height, channels: 3 } });
  const inputs = [];
  for (const format of ['jpeg', 'png', 'webp']) {
    const bytes = await image()
      .toFormat(format, format === 'png' ? { adaptiveFiltering: true } : {})
      .toBuffer();
    assert.ok(bytes.length < 10 * 1024 * 1024, format + ' too large: ' + bytes.length);
    inputs.push(new Blob([bytes], { type: 'image/' + format }));
  }
  // Multer stops at the limit itself. Exercise the last byte below it and 60 MP together.
  const large = await image().resize(10000, 6000, { fit: 'fill' }).jpeg({ quality: 40 }).toBuffer();
  const edge = new Blob([large, Buffer.alloc(10 * 1024 * 1024 - 1 - large.length)], {
    type: 'image/jpeg',
  });
  return { inputs, edge };
}

async function freshGallery({ account: { api }, wedding: { base } }) {
  const path = base + '/site';
  const site = await api('GET', path);
  if (site.media.gallery.length) await api('PATCH', path, { version: site.version, gallery: [] });
  assert.equal((await api('GET', path)).media.gallery.length, 0);
}

async function burst({ account: { api, request }, wedding: { base } }, files, sharp) {
  const path = base + '/site';
  const started = Date.now();
  await Promise.all(
    files.map(async (file, i) => {
      const data = new FormData();
      data.set('target', 'gallery');
      data.set('file', file, i + '.' + file.type.split('/')[1]);
      await api('POST', path + '/media', data);
    }),
  );
  const ms = Date.now() - started;
  const {
    media: { gallery },
  } = await api('GET', path);
  assert.equal(gallery.length, files.length);
  assert.equal(new Set(gallery.map((p) => p.id)).size, files.length);
  for (const photo of gallery) {
    assert.deepEqual(photo.widths, [480, 750, 960, 1200, 1600]);
    for (const width of photo.widths) {
      for (const type of ['webp', 'avif']) {
        const response = await request('GET', photo.src + '/' + width + '.' + type);
        assert.equal(response.headers.get('content-type'), 'image/' + type);
        assert.equal((await sharp(await response.bytes()).metadata()).width, width);
      }
    }
  }
  console.log('saved and checked', gallery.length, 'photos, upload ms', ms);
}

async function workload() {
  const { createRequire } = await import('node:module');
  const sharp = createRequire(new URL('../../apps/api/package.json', import.meta.url))('sharp');
  const { prepare, order } = await import('./print-pack.mjs');
  const dir = dirname(process.env.ENV_FILE);
  const mark = (name) => console.log('phase ' + name);
  mark('fixtures');
  const { inputs, edge } = await pictures(sharp);
  console.log(
    'input bytes',
    inputs.map((p) => p.size),
    edge.size,
  );
  const couples = [await prepareWedding(prepare), await prepareWedding(prepare)];
  const upload = (n) =>
    burst(
      couples[0],
      Array.from({ length: n }, (_, i) => inputs[i % inputs.length]),
      sharp,
    );
  async function print(n) {
    const pdfs = await Promise.all(
      couples
        .slice(0, n)
        .map(({ account, wedding }, i) => order(account, wedding, join(dir, 'pack-' + i + '.pdf'))),
    );
    console.log('packs', JSON.stringify(pdfs));
    if (n === 1) assert.ok(pdfs[0].ms <= 30000);
  }
  for (const n of [1, 2, 4, 8, 16]) {
    await freshGallery(couples[0]);
    mark('photos' + n);
    await upload(n);
  }
  await freshGallery(couples[0]);
  mark('edge');
  await burst(couples[0], [edge], sharp);
  for (const n of [1, 2]) {
    mark('pdf' + n);
    await print(n);
  }
  for (const backup of [false, true]) {
    await freshGallery(couples[0]);
    mark(backup ? 'combinedBackup' : 'combined');
    await Promise.all([
      upload(8),
      print(2),
      readAndReply(couples[Number(backup)]),
      backup ? run('bash', [join(root(), 'scripts/backup/backup.sh')]) : null,
    ]);
  }
  mark('recovery');
  await delay(15000);
}

const UPLOADERS = 20;
const PARALLEL = 100;
const MAX_UPLOAD = 10 * 1024 * 1024;

/** Sizes a zip says its entries unpack to, read from its central directory. */
function unpackedSize(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = zip.readUInt32LE(end + 16);
  let total = 0;
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    total += zip.readUInt32LE(at + 24);
    at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return total;
}

/**
 * 2,000 rows of 60 cells, near the reader's 4,000,000 characters of text. Markup it must scan
 * but keeps nothing of brings the workbook to 39 MiB, just under the 40 MiB it may unpack.
 */
async function worstSheet(ExcelJS) {
  const JSZip = createRequire(apiRequire.resolve('exceljs'))('jszip');
  const book = new ExcelJS.Workbook();
  const rows = book.addWorksheet('Гості');
  for (let r = 1; r <= 2001; r++) {
    rows.addRow(
      Array.from({ length: 60 }, (_, c) => (r + ':' + c + ' Олена Тарас Шевченко').slice(0, 32)),
    );
  }
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
  const name = 'xl/worksheets/sheet1.xml';
  const xml = await zip.file(name).async('string');
  const cells = xml.split('<c ').length - 1;
  const room = 39 * 1024 * 1024 - unpackedSize(Buffer.from(await book.xlsx.writeBuffer()));
  const pad = ' data-pad="' + 'x'.repeat(Math.floor(room / cells) - 13) + '" ';
  zip.file(name, xml.replaceAll('<c ', '<c' + pad));
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
}

/** The largest input of each kind that the API still takes. */
async function worstInputs(sharp, ExcelJS) {
  const { edge: photo } = await pictures(sharp);
  // A 50 MP picture, the contract limit, with enough detail to come close to 10 MiB.
  const [width, height] = [3480, 2610];
  const detail = await sharp(grainPixels(width, height), { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
  const png = await sharp(detail)
    .resize(8000, 6250, { fit: 'fill', kernel: 'nearest' })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
  assert.ok(png.length <= MAX_UPLOAD, 'contract too large: ' + png.length);
  const sheet = await worstSheet(ExcelJS);
  assert.ok(sheet.length <= MAX_UPLOAD, 'sheet too large: ' + sheet.length);
  console.log(
    'inputs: photo',
    photo.size,
    'contract',
    png.length,
    (await sharp(png).metadata()).width + 'x' + (await sharp(png).metadata()).height,
    'sheet',
    sheet.length,
    'unpacked',
    unpackedSize(sheet),
  );
  return {
    photo,
    contract: new Blob([png], { type: 'image/png' }),
    sheet: new Blob([sheet], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  };
}

async function uploader() {
  const account = client();
  const { api } = account;
  const email = 'upload-' + secret().slice(0, 12) + '@example.test';
  await api('POST', '/auth/register', { email, password: secret(), name: 'Олена', locale: 'uk' });
  await verify(email, api);
  const wedding = await api('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10),
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [{ kind: 'ceremony', startTime: '14:00' }],
  });
  const base = '/weddings/' + wedding.id;
  const { url } = await api('POST', base + '/billing/checkout', {});
  await api('POST', '/billing/fake/checkouts/' + url.split('/').pop() + '/complete');
  const vendor = await api('POST', base + '/budget/vendors', { name: 'Флорист' });
  return { account, base, vendorId: vendor.id };
}

function form(file, name, fields = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  data.set('file', file, name);
  return data;
}

const UPLOAD_KINDS = {
  photo: (u, file) =>
    u.account.attempt(
      'POST',
      u.base + '/site/media',
      form(file, 'photo.jpg', { target: 'gallery' }),
    ),
  contract: (u, file) =>
    u.account.attempt(
      'PUT',
      u.base + '/budget/vendors/' + u.vendorId + '/contract',
      form(file, 'contract.png'),
    ),
  sheet: (u, file) =>
    u.account.attempt('POST', u.base + '/guests/import/preview', form(file, 'guests.xlsx')),
};

async function together(count, request) {
  const codes = {};
  const started = Date.now();
  await Promise.all(
    Array.from({ length: count }, async (_, i) => {
      let code;
      try {
        code = await request(i);
      } catch (error) {
        code = error.cause?.code ?? error.name;
      }
      codes[code] = (codes[code] ?? 0) + 1;
    }),
  );
  return { codes, ms: Date.now() - started };
}

/** Bodies of 11 MB from nobody, more at a time until the web server gives way. */
async function flood() {
  const body = new Blob([Buffer.alloc(11 * 1000 * 1000, 0x61)]);
  const web = () =>
    docker(
      'inspect',
      '--format',
      'restarts={{.RestartCount}} oomKilled={{.State.OOMKilled}} status={{.State.Status}}',
      project + '-web-1',
    );
  // The uploads before may have restarted it; start from a healthy one.
  for (let i = 0; i < 120; i++) {
    const health = await docker(
      'inspect',
      '--format',
      '{{.State.Health.Status}}',
      project + '-web-1',
    );
    if (health === 'healthy') break;
    await delay(1000);
  }
  for (const count of [2, 4, 8, 12, 16, 24, 32, 48, 64]) {
    const before = await web();
    console.log('phase flood' + count);
    const { codes, ms } = await together(count, async () => {
      const response = await fetch(origin + '/api/v1/auth/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body,
      });
      await response.arrayBuffer();
      return response.status;
    });
    await delay(2000);
    const after = await web();
    console.log('flood', count, JSON.stringify(codes), ms + ' ms', 'web', before, '->', after);
    if (after !== before || Object.keys(codes).some((c) => c !== '413')) {
      console.log('flood gave way at', count, 'parallel bodies');
      return;
    }
  }
}

async function uploadWorkload() {
  const direct = process.env.MEASURE_API !== undefined;
  const mark = (name) => console.log('phase ' + (direct ? 'direct-' : '') + name);
  mark('fixtures');
  const inputs = await worstInputs(apiRequire('sharp'), apiRequire('exceljs'));
  const users = [];
  while (users.length < UPLOADERS) users.push(...(await Promise.all([1, 2, 3, 4].map(uploader))));
  for (const [kind, send] of Object.entries(UPLOAD_KINDS)) {
    for (const [label, from] of [
      ['one', () => users[0]],
      ['many', (i) => users[i % users.length]],
    ]) {
      mark(kind + '-' + label);
      const { codes, ms } = await together(PARALLEL, (i) => send(from(i), inputs[kind]));
      console.log(direct ? 'direct' : 'caddy', kind, label, JSON.stringify(codes), ms + ' ms');
      await delay(5000);
    }
  }
  if (!direct) {
    mark('flood');
    await flood();
  }
  mark('recovery');
  await delay(10000);
}

// Last, so that every constant above is defined when a workload starts.
if (process.argv[2] === 'workload') await (uploadScenario ? uploadWorkload() : workload());
else await main();

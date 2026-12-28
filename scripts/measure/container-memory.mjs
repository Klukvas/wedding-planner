// From the repository root, after building the four images (see launch-memory.md):
//   WP_SKIP_DOTENV=1 pnpm exec tsx scripts/measure/container-memory.mjs
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const project = 'wp-launch-5-mem';
const origin = 'https://localhost:18445';
const projectLabel = 'com.docker.compose.project=' + project;
const run = promisify(execFile);
const docker = async (...args) => (await run('docker', args)).stdout.trim();
const baseline = process.argv.includes('--baseline');
const root = () => (baseline ? dirname(process.env.ENV_FILE) : process.cwd());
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

async function settings(dir) {
  const password = secret();
  process.env.ENV_FILE = join(dir, 'settings');
  await writeFile(
    process.env.ENV_FILE,
    `COMPOSE_PROJECT_NAME=${project}
COMPOSE_EXTRA_FILE=docker-compose.test.yml
IMAGE_PREFIX=${project}
IMAGE_TAG=measure
SITE_ADDRESS=localhost
WEB_ORIGIN=${origin}
HTTP_PORT=18085
HTTPS_PORT=18445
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
  for (const port of [18085, 18445]) {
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
      project + '-api:measure',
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
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', process.argv[1], 'workload', ...(baseline ? ['--baseline'] : [])],
      {
        env: { ...process.env, NODE_EXTRA_CA_CERTS: ca, PATH: dir + ':' + process.env.PATH },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line.startsWith('phase ')) meter.mark(line.slice(6));
      else console.log(line);
    });
    assert.equal(await new Promise((resolve) => child.on('close', resolve)), 0);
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

async function main() {
  // Keep the host's provider, backup and project settings out of all subprocesses.
  for (const key of Object.keys(process.env)) {
    if (!['PATH', 'HOME', 'TMPDIR', 'WP_SLOT', 'RUNS'].includes(key)) delete process.env[key];
  }
  process.env.WP_SKIP_DOTENV = '1';
  const build = process.argv.includes('--build');
  assert.ok(!(build && baseline));
  const runs = Number(process.env.RUNS ?? 3);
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
        await compose('build');
        return;
      }
      if (baseline) await withoutLimits(dir);
      try {
        await measure(dir);
      } finally {
        await compose('down', '-v', '--timeout', '10');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

if (process.argv[2] === 'workload') await workload();
else await main();

function client() {
  const cookies = new Map();
  async function request(method, path, data) {
    const headers = { origin, cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') };
    for (const [key, value] of cookies) {
      if (key.endsWith('wp_csrf') || key.includes('wp_gc_')) headers['x-csrf-token'] = value;
    }
    let body = data;
    if (data && !(data instanceof FormData)) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(data);
    }
    const response = await fetch(origin + path, { method, headers, body, redirect: 'error' });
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
  return { api, send, request };
}

async function verify(email, api) {
  const basic = (await readFile(process.env.ENV_FILE, 'utf8')).match(/^GATE_BASIC=(.+)$/m)[1];
  async function mail(path) {
    const response = await fetch(origin + '/mail/api/v1/' + path, {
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

async function pictures(sharp) {
  const width = 4000,
    height = 3000;
  const pixels = Buffer.alloc(width * height * 3);
  // Correlated grain gives the encoders detail while keeping lossless PNG below 10 MiB.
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

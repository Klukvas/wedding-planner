// From the repository root, after building the four images (see launch-memory.md):
//   WP_SKIP_DOTENV=1 pnpm exec tsx scripts/measure/container-memory.mjs
// --scenario=uploads runs the parallel upload and large body checks in a stack of its own.
// --scenario=load runs the cases of load-scenarios.mjs (--cases=a,b), each after a restart.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { client, verify } from './load-client.mjs';
import { loadWorkload, pictures, uploadWorkload, uploaders } from './load-scenarios.mjs';
import {
  baseline,
  compose,
  containers,
  docker,
  monitor,
  networkClient,
  option,
  preflight,
  project,
  root,
  run,
  runWorkload,
  scenario,
  secret,
  settings,
  withoutLimits,
  workloadArgs,
  workloadEnv,
} from './stack.mjs';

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

/** The upload workload straight to the API and the mailbox, past Caddy and web. */
function directClient() {
  const env = { MEASURE_API: 'http://api:4000', MEASURE_MAIL: 'http://mailpit:8025' };
  return networkClient('container-memory.mjs', ['workload', ...process.argv.slice(2)], env);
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

/** One stack; the workload restarts its services before each case. */
async function measureLoad(dir) {
  const meter = monitor();
  try {
    await delay(500);
    meter.mark('cold');
    await compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '180');
    const ca = join(dir, 'ca.crt');
    await docker('cp', project + '-caddy-1:/data/caddy/pki/authorities/local/root.crt', ca);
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
  const runs = Number(process.env.RUNS ?? (scenario === 'launch' ? 3 : 1));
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
        await { launch: measure, uploads: measureUploads, load: measureLoad }[scenario](dir);
      } finally {
        await compose('down', '-v', '--timeout', '10');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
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

async function freshGallery({ account: { api }, base }) {
  const path = base + '/site';
  const site = await api('GET', path);
  if (site.media.gallery.length) await api('PATCH', path, { version: site.version, gallery: [] });
  assert.equal((await api('GET', path)).media.gallery.length, 0);
}

async function checkGallery({ account: { request, api }, base }, n, sharp) {
  const {
    media: { gallery },
  } = await api('GET', base + '/site');
  assert.equal(gallery.length, n);
  assert.equal(new Set(gallery.map((p) => p.id)).size, n);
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
}

/** The API takes two uploads per user at once, so n photos at once need n / 2 owners. */
const PER_OWNER = 2;

async function burst(owners, files, sharp) {
  const shares = Array.from({ length: Math.ceil(files.length / PER_OWNER) }, (_, i) => [
    owners[i],
    files.slice(i * PER_OWNER, (i + 1) * PER_OWNER),
  ]);
  assert.ok(
    shares.every(([owner]) => owner),
    'Not enough owners for ' + files.length + ' photos',
  );
  const started = Date.now();
  await Promise.all(
    shares.flatMap(([{ account, base }, mine]) =>
      mine.map(async (file, i) => {
        const data = new FormData();
        data.set('target', 'gallery');
        data.set('file', file, i + '.' + file.type.split('/')[1]);
        await account.api('POST', base + '/site/media', data);
      }),
    ),
  );
  const ms = Date.now() - started;
  for (const [owner, mine] of shares) await checkGallery(owner, mine.length, sharp);
  console.log('saved and checked', files.length, 'photos, upload ms', ms);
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
  const first = { account: couples[0].account, base: couples[0].wedding.base };
  const owners = [first, ...(await uploaders(16 / PER_OWNER - 1))];
  const freshGalleries = async () => {
    for (const owner of owners) await freshGallery(owner);
  };
  const upload = (n) =>
    burst(
      owners,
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
    await freshGalleries();
    mark('photos' + n);
    await upload(n);
  }
  await freshGalleries();
  mark('edge');
  await burst(owners, [edge], sharp);
  for (const n of [1, 2]) {
    mark('pdf' + n);
    await print(n);
  }
  for (const backup of [false, true]) {
    await freshGalleries();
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

const WORKLOADS = { launch: workload, uploads: uploadWorkload, load: loadWorkload };

// Last, so that every function above is defined when a workload starts.
if (process.argv[2] === 'workload') await WORKLOADS[scenario]();
else await main();

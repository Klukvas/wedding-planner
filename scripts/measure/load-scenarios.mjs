// What container-memory.mjs sends in --scenario=uploads and --scenario=load. Every amount is an
// option with a small default; a run that needs more asks for it.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { client, multipart, send, startProbe, tally, together, verify } from './load-client.mjs';
import {
  apiRequire,
  count,
  docker,
  networkClient,
  option,
  origin,
  project,
  restartCounts,
  restartStack,
  run,
  secret,
} from './stack.mjs';

const PARALLEL = count('parallel', 20);
const ACCOUNTS = count('accounts', 20);
const MAX_UPLOAD = 10 * 1024 * 1024;
const LOGO_MAX = 2 * 1024 * 1024;

// Correlated grain gives the encoders detail while keeping lossless PNG below 10 MiB.
export function grainPixels(width, height) {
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

export async function pictures(sharp) {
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

const weddingInput = () => ({
  partner1Name: 'Олена',
  partner2Name: 'Тарас',
  date: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10),
  city: 'Львів',
  locales: ['uk'],
  defaultLocale: 'uk',
  events: [{ kind: 'ceremony', startTime: '14:00' }],
});

/** A paid wedding of this account, as its API path. */
async function paidWedding(api) {
  const wedding = await api('POST', '/weddings', weddingInput());
  const base = '/weddings/' + wedding.id;
  const { url } = await api('POST', base + '/billing/checkout', {});
  await api('POST', '/billing/fake/checkouts/' + url.split('/').pop() + '/complete');
  return base;
}

async function uploader() {
  const account = client();
  const { api } = account;
  const email = 'upload-' + secret().slice(0, 12) + '@example.test';
  const password = secret();
  await api('POST', '/auth/register', { email, password, name: 'Олена', locale: 'uk' });
  await verify(email, api);
  const base = await paidWedding(api);
  const vendor = await api('POST', base + '/budget/vendors', { name: 'Флорист' });
  return { account, base, vendorId: vendor.id, email, password };
}

export async function uploaders(n) {
  const users = [];
  while (users.length < n) users.push(...(await Promise.all([1, 2, 3, 4].map(uploader))));
  return users.slice(0, n);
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

/** Large bodies from nobody, more at a time until the web server gives way. */
async function flood() {
  const body = new Blob([Buffer.alloc(count('flood-bytes', 11e6), 0x61)]);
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
  const steps = option('flood-steps', '2,4,8').split(',').map(Number);
  for (const n of steps) {
    const before = await web();
    console.log('phase flood' + n);
    const { codes, ms } = await together(n, async () => {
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
    console.log('flood', n, JSON.stringify(codes), ms + ' ms', 'web', before, '->', after);
    if (after !== before || Object.keys(codes).some((c) => c !== '413')) {
      console.log('flood gave way at', n, 'parallel bodies');
      return;
    }
  }
}

export async function uploadWorkload() {
  const direct = process.env.MEASURE_API !== undefined;
  const mark = (name) => console.log('phase ' + (direct ? 'direct-' : '') + name);
  mark('fixtures');
  const inputs = await worstInputs(apiRequire('sharp'), apiRequire('exceljs'));
  const users = await uploaders(ACCOUNTS);
  for (const [kind, upload] of Object.entries(UPLOAD_KINDS)) {
    for (const [label, from] of [
      ['one', () => users[0]],
      ['many', (i) => users[i % users.length]],
    ]) {
      mark(kind + '-' + label);
      const { codes, ms } = await together(PARALLEL, (i) => upload(from(i), inputs[kind]));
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

// --- Load cases: each starts from restarted services and runs with the probe asking. ---

const json = { 'content-type': 'application/json' };
const filler = (bytes) => Buffer.alloc(bytes, 0x61);

/** The largest JSON body the parser takes, made of as many small objects as fit. */
function objectArray(bytes) {
  const n = Math.floor((bytes - 2) / 3);
  return Buffer.from('[' + Array(n).fill('{}').join(',') + ']');
}

const report = { kind: 'Error', message: 'measure', path: '/en' };
const reportBody = Buffer.from(JSON.stringify({ name: 'Error', stack: 'at measure', ...report }));

/** Cases a stranger can send, so a second address can share them; `n` is this address's part. */
const ANONYMOUS = {
  'api-large': (n) => {
    const body = filler(count('large-bytes', 11e6));
    return together(
      n,
      async () => (await send({ path: '/api/v1/auth/login', headers: json, body })).key,
    );
  },
  // A body no page takes, and a form sent before the page's scripts have loaded.
  'page-large': (n) => pageBodies(n, 'text/plain'),
  'page-form': (n) => pageBodies(n, 'application/x-www-form-urlencoded'),
  'json-objects': (n) => {
    const body = objectArray(count('json-bytes', 1024 * 1024 - 16));
    return together(
      n,
      async () => (await send({ path: '/api/v1/auth/login', headers: json, body })).key,
    );
  },
  'monitoring-many': (n) =>
    together(n, async () => {
      const result = await send({ path: '/monitoring', headers: json, body: reportBody });
      return result.key;
    }),
  slow: (n) => slowBodies(n),
  // Failed sign-ins of one address for the address given as --target.
  'check-login': (n) => wrongLogins(n, option('target')),
};

function pageBodies(n, type) {
  const body = filler(count('large-bytes', 11e6));
  const headers = { 'content-type': type };
  return together(n, async () => (await send({ path: '/en', headers, body })).key);
}

async function wrongLogins(n, email, headers = {}) {
  const answers = tally();
  for (let i = 0; i < n; i++) {
    const body = Buffer.from(JSON.stringify({ email, password: 'wrong-' + secret().slice(0, 12) }));
    answers.add(
      (await send({ path: '/api/v1/auth/login', headers: { ...json, ...headers }, body })).key,
    );
  }
  return { codes: answers.counts };
}

/** Slow bodies to the API, a page and the error reports in turn; how long each stays open. */
async function slowBodies(n) {
  const bytes = count('slow-bytes', 48 * 1024);
  const rate = count('slow-rate', 200);
  const timeout = count('slow-limit', 120) * 1000;
  const targets = [
    ['/api/v1/auth/login', bytes],
    ['/en', bytes],
    ['/monitoring', Math.min(bytes, 15_000)],
  ];
  const byTarget = {};
  await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      const [path, size] = targets[i % targets.length];
      const { key, ms } = await send({ path, headers: json, size, rate, timeout });
      const row = (byTarget[path] ??= { answers: tally(), ms: [] });
      row.answers.add(key);
      row.ms.push(ms);
    }),
  );
  return Object.fromEntries(
    Object.entries(byTarget).map(([path, { answers, ms }]) => [
      path,
      {
        codes: answers.counts,
        maxMs: Math.max(...ms),
        medianMs: ms.sort((a, b) => a - b)[ms.length >> 1],
      },
    ]),
  );
}

/** Runs part of an anonymous case from a container on the stack's network, a second address. */
async function fromNetwork(name, n, extra = []) {
  const args = ['part', name, String(n), ...process.argv.slice(3), ...extra];
  const env = { MEASURE_EDGE: 'caddy:443' };
  const { stdout } = await run('docker', networkClient('load-scenarios.mjs', args, env), {
    maxBuffer: 1 << 24,
  });
  const line = stdout.split('\n').find((l) => l.startsWith('part '));
  return JSON.parse(line.slice(5));
}

const merge = (a, b) => {
  if (!b) return a;
  if (a.codes) {
    const codes = { ...a.codes };
    for (const [key, n] of Object.entries(b.codes)) codes[key] = (codes[key] ?? 0) + n;
    return { codes, ms: Math.max(a.ms, b.ms) };
  }
  return { host: a, network: b };
};

async function anonymous(name, total) {
  const split = process.argv.includes('--split');
  const away = split ? Math.floor(total / 2) : 0;
  const [here, there] = await Promise.all([
    ANONYMOUS[name](total - away),
    away ? fromNetwork(name, away) : null,
  ]);
  return merge(here, there);
}

const CASE_SIZES = {
  'api-large': () => count('large-count', 20),
  'page-large': () => count('large-count', 20),
  'page-form': () => count('large-count', 20),
  'json-objects': () => count('json-count', 20),
  'monitoring-many': () => count('monitoring-count', 50),
  slow: () => count('slow-count', 20),
};

async function monitoringOne() {
  const { key, ms } = await send({ path: '/monitoring', headers: json, body: reportBody });
  return { codes: { [key]: 1 }, ms };
}

/** One upload at a phone's pace while slow bodies keep the edge busy around it. */
async function honest(users, inputs) {
  const rate = count('honest-rate', 32_000);
  const load = count('honest-load', 10);
  const user = users.at(-1);
  const { type, body } = multipart(
    { target: 'gallery' },
    Buffer.from(await inputs.photo.arrayBuffer()),
    'photo.jpg',
    'image/jpeg',
  );
  const background = tally();
  let running = true;
  const keepBusy = async (i) => {
    while (running) {
      const path = ['/api/v1/auth/login', '/en'][i % 2];
      const size = count('slow-bytes', 48 * 1024);
      const { key, ms } = await send({ path, headers: json, size, rate: 200, timeout: 120_000 });
      background.add(key);
      // A body refused at once is sent again after a pause, not in a tight loop.
      if (ms < 1000) await delay(1000);
    }
  };
  const busy = Array.from({ length: load }, (_, i) => keepBusy(i));
  const headers = { ...user.account.identity(), 'content-type': type };
  const upload = await send({
    path: '/api/v1' + user.base + '/site/media',
    headers,
    body,
    rate,
    timeout: 15 * 60_000,
  });
  running = false;
  await Promise.all(busy);
  return { codes: { [upload.key]: 1 }, ms: upload.ms, background: background.counts };
}

const sheetPreview = (user, file) =>
  UPLOAD_KINDS.sheet(user, file).catch((e) => e.cause?.code ?? e.name);

/** A list of random text, which packs almost as badly as a stored preview may. */
function noiseList(bytes) {
  const rows = [];
  for (let size = 0; size < bytes; size += 1010) {
    rows.push(Array.from({ length: 10 }, () => randomBytes(75).toString('base64')).join(','));
  }
  return new Blob([rows.join('\n')], { type: 'text/csv' });
}

/**
 * Three weddings for each person, the most previews a person may keep. A couple keeps one active
 * wedding, so the other two belong to a studio of the same person.
 */
async function previewSlots(fillers) {
  for (let i = 0; i < fillers.length; i += 4) {
    await Promise.all(
      fillers.slice(i, i + 4).map(async (user) => {
        if (user.weddings) return;
        const studio = await paidStudio(user.account.api, 'studio_start');
        user.weddings = [user.base, await studio.wedding(), await studio.wedding()];
      }),
    );
  }
  return fillers.flatMap((user) => user.weddings.map((base) => ({ ...user, base })));
}

/**
 * Fills the store from many people, asks as one more person while it is full, then lets every
 * row expire, removes them as the nightly sweep does and fills it again: does the table grow?
 */
async function fillStore(users, inputs) {
  const fillers = users.slice(0, count('fill-accounts', 0));
  const stranger = users.at(-1);
  assert.ok(!fillers.includes(stranger), 'The second person must not fill the store');
  const slots = await previewSlots(fillers);
  const noise = noiseList(count('noise-bytes', 1_250_000));
  const fillAll = async () => {
    const answers = tally();
    for (const slot of slots) answers.add(await sheetPreview(slot, noise));
    return answers.counts;
  };
  const out = { slots: slots.length, noiseBytes: noise.size, filled: await fillAll() };
  out.full = await previewStore();
  out.secondPerson = await sheetPreview(stranger, inputs.sheet);
  out.ownReplaced = await sheetPreview(slots[0], noise);
  // The rows' half hour, without waiting for it; the delete is the one sweepPreviews runs.
  await sql(`UPDATE "ImportPreview" SET "expiresAt" = now() - interval '1 second'`);
  out.swept = await sql(`DELETE FROM "ImportPreview" WHERE "expiresAt" <= now()`);
  out.afterSweep = await previewStore();
  out.secondPersonAfterSweep = await sheetPreview(stranger, inputs.sheet);
  await delay(count('vacuum-seconds', 90) * 1000);
  out.afterWait = await previewStore();
  out.vacuum = await sql(
    `SELECT relname || ' ' || coalesce(last_autovacuum::text, 'never') FROM pg_stat_all_tables
     WHERE relid IN ('"ImportPreview"'::regclass,
       (SELECT reltoastrelid FROM pg_class WHERE oid = '"ImportPreview"'::regclass))`,
  );
  out.refilled = await fillAll();
  out.afterRefill = await previewStore();
  return out;
}

/**
 * Worst previews one after another, while a signed-in visitor keeps logging in. With
 * --fill-accounts=N the store is then filled and emptied as well (fillStore).
 */
async function previews(users, inputs) {
  const n = count('previews', 10);
  const accounts = users.slice(0, count('preview-accounts', 5));
  const redis = { start: await redisMemory(), max: 0 };
  const store = { start: await previewStore(), maxDiskMiB: 0 };
  const canary = tally();
  let running = true;
  const watch = (async () => {
    while (running) {
      const used = await redisMemory();
      if (typeof used === 'number') redis.max = Math.max(redis.max, used);
      const kept = await previewStore();
      if (kept.diskMiB) store.maxDiskMiB = Math.max(store.maxDiskMiB, kept.diskMiB);
      await delay(1000);
    }
  })();
  const login = (async () => {
    const visitor = client();
    while (running) {
      const { email, password } = accounts[0];
      canary.add(await visitor.attempt('POST', '/auth/login', { email, password }));
      await delay(3000);
    }
  })();
  const answers = tally();
  for (let i = 0; i < n; i++) {
    answers.add(await sheetPreview(accounts[i % accounts.length], inputs.sheet));
  }
  const fill = count('fill-accounts', 0) ? await fillStore(users, inputs) : undefined;
  running = false;
  await Promise.all([watch, login]);
  return {
    codes: answers.counts,
    fill,
    canary: canary.counts,
    redis: { ...redis, end: await redisMemory() },
    store: { ...store, end: await previewStore() },
  };
}

const sql = (query) =>
  docker('exec', project + '-postgres-1', 'psql', '-U', 'wedding', '-d', 'wedding', '-Atc', query);

/** Live previews, their packed bytes and the table with its TOAST and indexes on disk, in MiB. */
async function previewStore() {
  try {
    const [rows, packed, disk] = (
      await sql(`SELECT count(*) FILTER (WHERE "expiresAt" > now()),
        coalesce(sum("size") FILTER (WHERE "expiresAt" > now()), 0),
        pg_total_relation_size('"ImportPreview"') FROM "ImportPreview"`)
    )
      .split('|')
      .map(Number);
    const round = (n) => Math.round((n / 1048576) * 10) / 10;
    return { rows, packedMiB: round(packed), diskMiB: round(disk) };
  } catch {
    return { down: true };
  }
}

/** Previews kept by an earlier case would count against the store of the next one. */
async function forgetPreviews() {
  try {
    const removed = await sql('DELETE FROM "ImportPreview"');
    if (removed !== 'DELETE 0') console.log('stored previews:', removed);
  } catch (error) {
    console.log('could not remove stored previews:', error.message.split('\n')[0]);
  }
}

/** used_memory of the main Redis in MiB, or why it could not be read. */
async function redisMemory() {
  try {
    const info = await docker('exec', project + '-redis-1', 'redis-cli', 'info', 'memory');
    return Math.round((Number(info.match(/^used_memory:(\d+)/m)[1]) / 1048576) * 10) / 10;
  } catch {
    return 'down';
  }
}

const address = () =>
  '10.' + [...secret().slice(0, 6).match(/../g)].map((h) => parseInt(h, 16)).join('.');

/** A paid studio of this account: its API path and a way to add weddings to it. */
async function paidStudio(api, planKey) {
  const studio = await api('POST', '/studios', { name: 'Майстерня ' + secret().slice(0, 6) });
  const base = '/studios/' + studio.id;
  const { url } = await api('POST', base + '/billing/checkout', { planKey });
  await api('POST', '/billing/fake/checkouts/' + url.split('/').pop() + '/complete');
  const wedding = async () =>
    '/weddings/' + (await api('POST', base + '/weddings', weddingInput())).id;
  return { base, wedding };
}

/** A studio owner on the plan that allows a logo. */
async function studioOwner() {
  const account = client();
  const { api } = account;
  const email = 'studio-' + secret().slice(0, 12) + '@example.test';
  await api('POST', '/auth/register', { email, password: secret(), name: 'Ірина', locale: 'uk' });
  await verify(email, api);
  const { base } = await paidStudio(api, 'studio_brand');
  return { account, base };
}

/** Each kind of upload at its largest, as [account, path, method, fields, file, name, type]. */
async function largestUploads(users, inputs, sharp) {
  const owner = await studioOwner();
  // 12 MP, under the 16 MP a logo may have, padded after its end to the last byte of the limit.
  const picture = await sharp(grainPixels(4000, 3000), {
    raw: { width: 4000, height: 3000, channels: 3 },
  })
    .jpeg({ quality: 30 })
    .toBuffer();
  assert.ok(picture.length < LOGO_MAX, 'logo too large: ' + picture.length);
  const logo = Buffer.concat([picture, Buffer.alloc(LOGO_MAX - 1 - picture.length)]);
  // The contract limit itself, as a PDF, which is stored as sent.
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n%'),
    filler(MAX_UPLOAD - 13),
    Buffer.from('\n'),
  ]);
  const file = async (blob) => Buffer.from(await blob.arrayBuffer());
  const [photo, contract, sheet] = users.slice(1, 4);
  return {
    photo: [
      photo,
      photo.base + '/site/media',
      'POST',
      { target: 'gallery' },
      await file(inputs.photo),
      'photo.jpg',
      'image/jpeg',
    ],
    contract: [
      contract,
      contract.base + '/budget/vendors/' + contract.vendorId + '/contract',
      'PUT',
      {},
      pdf,
      'contract.pdf',
      'application/pdf',
    ],
    sheet: [
      sheet,
      sheet.base + '/guests/import/preview',
      'POST',
      {},
      await file(inputs.sheet),
      'guests.xlsx',
      inputs.sheet.type,
    ],
    logo: [owner, owner.base + '/brand/logo', 'PUT', {}, logo, 'logo.jpg', 'image/jpeg'],
  };
}

async function uploadEach(uploads, rate) {
  const entries = await Promise.all(
    Object.entries(uploads).map(async ([kind, [user, path, method, fields, file, name, type]]) => {
      const { type: contentType, body } = multipart(fields, file, name, type);
      const headers = { ...user.account.identity(), 'content-type': contentType };
      const result = await send({
        path: '/api/v1' + path,
        method,
        headers,
        body,
        rate,
        timeout: 15 * 60_000,
      });
      return [kind, { key: result.key, ms: result.ms, bytes: file.length }];
    }),
  );
  return Object.fromEntries(entries);
}

/** What the brief asks to check by hand on the stack after the change. */
async function checks(users, inputs) {
  const out = {};
  const target = 'nobody-' + secret().slice(0, 8) + '@example.test';
  out.firstAddress = await wrongLogins(10, target);
  const forged = {
    'x-wp-client-ip': address(),
    'x-forwarded-for': address(),
    'x-real-ip': address(),
    'x-wp-internal': secret(),
  };
  out.forgedHeaders = await wrongLogins(3, target, forged);
  out.secondAddress = await fromNetwork('check-login', 3, ['--target=' + target]);
  out.firstAgain = await wrongLogins(1, target);
  const reportAnswer = await send({ path: '/monitoring', headers: json, body: reportBody });
  out.monitoring = { ...reportAnswer, emptyBody: reportAnswer.bytes === 0 };
  const visitor = client();
  out.login = await visitor.attempt('POST', '/auth/login', {
    email: users[0].email,
    password: users[0].password,
  });
  out.page = (await send({ method: 'GET', path: '/en' })).key;
  const uploads = await largestUploads(users, inputs, apiRequire('sharp'));
  out.full = await uploadEach(uploads);
  out.paced = await uploadEach(uploads, count('honest-rate', 32_000));
  return out;
}

const UPLOAD_CASES = Object.keys(UPLOAD_KINDS).flatMap((kind) =>
  ['one', 'many'].map((label) => 'upload-' + kind + '-' + label),
);
const ALL_CASES = [
  ...Object.keys(CASE_SIZES),
  ...UPLOAD_CASES,
  'monitoring-one',
  'honest',
  'previews',
  'checks',
];

function runCase(name, users, inputs) {
  if (CASE_SIZES[name]) return anonymous(name, CASE_SIZES[name]());
  if (name === 'monitoring-one') return monitoringOne();
  if (name === 'honest') return honest(users, inputs);
  if (name === 'previews') return previews(users, inputs);
  if (name === 'checks') return checks(users, inputs);
  const [, kind, label] = name.split('-');
  const from = label === 'one' ? () => users[0] : (i) => users[i % users.length];
  return together(PARALLEL, (i) => UPLOAD_KINDS[kind](from(i), inputs[kind]));
}

/** A few ordinary visits, so that idle readings are of servers that have answered before. */
async function warmUp() {
  for (let i = 0; i < 5; i++) {
    for (const path of ['/api/v1/health', '/en']) await send({ method: 'GET', path });
  }
}

const changed = (before, after) =>
  Object.fromEntries(
    Object.entries(after).map(([service, now]) => [
      service,
      { restarts: now.restarts - before[service].restarts, oomKilled: now.oomKilled },
    ]),
  );

export async function loadWorkload() {
  const cases = option('cases', ALL_CASES.filter((c) => c !== 'checks').join(',')).split(',');
  for (const name of cases) assert.ok(ALL_CASES.includes(name), 'Unknown case ' + name);
  const mark = (name) => console.log('phase ' + name);
  mark('fixtures');
  const signedIn = cases.some((c) => !CASE_SIZES[c] && c !== 'monitoring-one');
  const inputs = signedIn ? await worstInputs(apiRequire('sharp'), apiRequire('exceljs')) : null;
  const users = signedIn ? await uploaders(ACCOUNTS) : [];
  for (const name of cases) {
    mark('restart-' + name);
    await forgetPreviews();
    const sick = await restartStack();
    if (sick.length) console.log('not healthy before', name + ':', sick.join(', '));
    await warmUp();
    const before = await restartCounts();
    // The probe's own pages cost the web server memory, so idle is measured with it asking.
    const every = count('probe-ms', 250);
    mark('idle-' + name);
    const stopIdle = startProbe({ every });
    await delay(count('idle-seconds', 20) * 1000);
    const idle = await stopIdle();
    mark(name);
    const stop = startProbe({ every });
    const result = await runCase(name, users, inputs);
    const probe = await stop();
    await delay(count('settle', 5) * 1000);
    const restarts = changed(before, await restartCounts());
    console.log(
      'result ' + name + ' ' + JSON.stringify({ ...result, probe, idle, restarts, sick }),
    );
  }
  mark('done');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === 'part') {
  const [, , , name, n] = process.argv;
  console.log('part ' + JSON.stringify(await ANONYMOUS[name](Number(n))));
}

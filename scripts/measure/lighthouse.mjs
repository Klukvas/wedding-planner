// Lighthouse (default mobile preset, cold cache) for the guest pages of a published wedding with a
// photo and three events, and for two public pages. Needs a production build running:
//   WP_SLOT=0 pnpm e2e --serve                               (in another terminal)
//   WP_SLOT=0 pnpm exec tsx scripts/measure/lighthouse.mjs
// Pages are measured as production serves them: over TLS and HTTP/2, through the Caddy image of
// docker-compose.prod.yml, which the script starts in a container of its own and removes. That
// needs Docker. PROTOCOL=http1 measures the web server directly over plain HTTP/1.1 instead.
// Environment: WP_SLOT (0), BASE_URL, DATABASE_URL (default: the e2e database of the slot),
// STORAGE_DIR (var/e2e/storage), OUT (var/measure/lighthouse.json), RUNS (5 per page),
// TEMPLATES (olive,photo; "photo" and "poster" show the photo), LCP_BUDGET_MS (2000),
// CLS_BUDGET (0.05), CHROME_PATH (/opt/pw-browsers/chromium), PROTOCOL (h2), TLS_PORT (the web
// port + 443).
// The budgets hold the median of the guest pages; the public pages are only reported. Lighthouse
// cannot measure INP, so total blocking time is printed as its proxy. The invitation is measured
// as a guest first sees it, under the envelope.
// Exit code: 0 within budget, 1 budget missed, 2 nothing could be measured.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, request } from '@playwright/test';
import { fromRoot } from '@wp/config/paths';
import landing from '../../messages/uk/landing.json' with { type: 'json' };
import { buildHouseholds } from '../synthetic/guests.js';
import { createRandom } from '../synthetic/random.js';
import { address, BASE, createAccount, load, median, requireStack, writeResult } from './lib.mjs';

const VERSION = '13.9.1';
const RUNS = Number(process.env.RUNS ?? 5);
const TEMPLATES = (process.env.TEMPLATES ?? 'olive,photo').split(',');
const BUDGET = {
  lcpMs: Number(process.env.LCP_BUDGET_MS ?? 2000),
  cls: Number(process.env.CLS_BUDGET ?? 0.05),
};
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium';
const PROTOCOL = process.env.PROTOCOL ?? 'h2';
assert.ok(['h2', 'http1'].includes(PROTOCOL), 'PROTOCOL is "h2" or "http1"');
// sharp is a dependency of the API, not of the root.
const sharp = createRequire(fromRoot('apps/api/package.json'))('sharp');
const run = promisify(execFile);

/**
 * The reverse proxy of deploy/Caddyfile in front of the web server: TLS (with a certificate of
 * Caddy's own authority), HTTP/2 and the same compression. Returns the address to measure and
 * how to take the proxy down.
 */
async function startProxy(dir) {
  const web = new URL(BASE);
  const port = Number(process.env.TLS_PORT ?? Number(web.port || 80) + 443);
  const compose = await readFile(fromRoot('docker-compose.prod.yml'), 'utf8');
  const image = compose.match(/image: (caddy:\S+)/)?.[1];
  assert.ok(image, 'No Caddy image in docker-compose.prod.yml');
  const config = join(dir, 'Caddyfile');
  await writeFile(
    config,
    `{
  admin off
  skip_install_trust
  auto_https disable_redirects
  servers {
    protocols h1 h2
  }
}
https://localhost:${port} {
  tls internal
  encode zstd gzip
  reverse_proxy ${web.host}
}
`,
  );
  const name = `wp-measure-caddy-${port}`;
  const started = spawnSync(
    'docker',
    ['run', '--detach', '--rm', '--network', 'host', '--name', name].concat([
      '--volume',
      `${config}:/etc/caddy/Caddyfile:ro`,
      image,
    ]),
    { encoding: 'utf8' },
  );
  assert.equal(started.status, 0, `Caddy did not start: ${started.stderr}`);
  const stop = () => spawnSync('docker', ['rm', '--force', name], { stdio: 'ignore' });
  process.once('exit', stop);
  const origin = `https://localhost:${port}`;
  // Its certificate is checked by nobody here, so a plain request only asks whether it listens.
  for (let i = 0; i < 100; i += 1) {
    const probe = spawnSync('curl', ['-ksf', '-o', '/dev/null', `${origin}/api/v1/health`]);
    if (probe.status === 0) return { origin, stop };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  stop();
  throw new Error(`Caddy does not answer at ${origin}`);
}

/** Soft shapes under a fine grain: about as heavy as a detailed photograph from a phone. */
async function photo() {
  const random = createRandom(7);
  const noise = (width, height, from, span) => {
    const data = Buffer.alloc(width * height * 3);
    for (let i = 0; i < data.length; i += 1) data[i] = from + Math.floor(random.next() * span);
    return sharp(data, { raw: { width, height, channels: 3 } });
  };
  const size = { width: 1600, height: 2400 };
  const shapes = await noise(24, 36, 40, 180).resize(size).raw().toBuffer();
  const grain = await noise(800, 1200, 98, 60).resize(size).png().toBuffer();
  return sharp(shapes, { raw: { ...size, channels: 3 } })
    .composite([{ input: grain, blend: 'soft-light' }])
    .jpeg({ quality: 88 })
    .toBuffer();
}

async function publish(account) {
  const { api, send } = account;
  const wedding = await api('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10),
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [
      { kind: 'ceremony', startTime: '14:00' },
      { kind: 'banquet', startTime: '16:00' },
      { kind: 'afterparty', startTime: '22:00' },
    ],
  });
  const base = `/weddings/${wedding.id}`;
  const family = buildHouseholds(createRandom(1), 'measure', 150).find(
    (h) => h.language === 'uk' && h.guests.length === 3,
  );
  const household = await api('POST', `${base}/households`, {
    name: family.name,
    guests: family.guests.map(({ firstName, lastName, ageGroup }) => ({
      firstName,
      lastName,
      ageGroup,
    })),
  });
  const { url } = await api('POST', `${base}/households/${household.id}/invite-link`);
  await send('POST', `${base}/site/media`, {
    multipart: {
      target: 'hero',
      file: { name: 'hero.jpg', mimeType: 'image/jpeg', buffer: await photo() },
    },
  });
  await api('PUT', `${base}/site/publication`, { published: true });
  return {
    link: new URL(url).pathname,
    style: async (templateKey) => {
      const { version } = await api('GET', `${base}/site`);
      await api('PATCH', `${base}/site`, { version, templateKey });
    },
  };
}

/** Exchanges the personal link as a browser does and returns the guest's cookies. */
async function openLink(link) {
  const context = await request.newContext({
    baseURL: BASE,
    extraHTTPHeaders: { 'x-forwarded-for': address() },
  });
  const response = await context.get(link, { maxRedirects: 0 });
  const path = response.headers().location ?? '';
  assert.match(path, /^\/g\/(?!status)[^/]+$/, `The personal link led to "${path}"`);
  const { cookies } = await context.storageState();
  await context.dispose();
  return { path, cookies };
}

/** The page a browser gets with these cookies is the expected one and shows the expected words. */
async function preflight(browser, { url, text, cookies, forwardedFor }) {
  const context = await browser.newContext({
    extraHTTPHeaders: { 'x-forwarded-for': forwardedFor },
    ignoreHTTPSErrors: true,
  });
  await context.addCookies(cookies);
  const page = await context.newPage();
  const response = await page.goto(url);
  assert.equal(response.status(), 200, `${url}: status ${response.status()}`);
  assert.equal(page.url(), url, `${url} led elsewhere`);
  await page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 15_000 });
  await context.close();
}

// Lighthouse does not report what the measured page said, so this adds a gatherer and an audit
// that hand back its visible text. Plain objects, because the config cannot import Lighthouse.
const CONFIG = `
const shown = {
  meta: { supportedModes: ['navigation'] },
  startInstrumentation() {},
  startSensitiveInstrumentation() {},
  stopSensitiveInstrumentation() {},
  stopInstrumentation() {},
  getArtifact: ({ driver }) =>
    driver.executionContext.evaluate(() => document.body.innerText, { args: [] }),
};
class VisibleText {
  static get meta() {
    return {
      id: 'visible-text',
      title: 'Visible text',
      failureTitle: 'Visible text',
      description: 'What the measured page showed.',
      requiredArtifacts: ['VisibleText'],
    };
  }
  static audit({ VisibleText }) {
    return { score: 1, details: { type: 'debugdata', text: VisibleText } };
  }
}
export default {
  extends: 'lighthouse:default',
  artifacts: [{ id: 'VisibleText', gatherer: { instance: shown } }],
  audits: [{ implementation: VisibleText }],
  categories: { measured: { title: 'Measured', auditRefs: [{ id: 'visible-text', weight: 0 }] } },
};
`;

async function audit(dir, { url, text, cookies, forwardedFor }) {
  const headers = join(dir, 'headers.json');
  const cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  await writeFile(
    headers,
    JSON.stringify({ 'x-forwarded-for': forwardedFor, ...(cookie ? { Cookie: cookie } : {}) }),
  );
  const report = join(dir, 'report.json');
  const config = join(dir, 'config.mjs');
  await writeFile(config, CONFIG);
  // Every call is a new browser with an empty profile: a cold cache.
  await run(
    'npx',
    [
      '--yes',
      `lighthouse@${VERSION}`,
      url,
      `--config-path=${config}`,
      '--only-categories=performance,measured',
      '--output=json',
      `--output-path=${report}`,
      `--extra-headers=${headers}`,
      // The certificate of the local proxy is signed by an authority Chrome does not know.
      '--chrome-flags=--headless --no-sandbox --ignore-certificate-errors',
      '--no-enable-error-reporting',
      '--quiet',
    ],
    { env: { ...process.env, CHROME_PATH: CHROME }, timeout: 240_000, maxBuffer: 1 << 26 },
  );
  const lhr = JSON.parse(await readFile(report, 'utf8'));
  assert.equal(lhr.runtimeError, undefined, `${url}: ${lhr.runtimeError?.message}`);
  assert.equal(lhr.finalDisplayedUrl, url, `${url}: measured ${lhr.finalDisplayedUrl} instead`);
  const document = lhr.audits['network-requests'].details.items.find(
    (item) => item.resourceType === 'Document',
  );
  assert.deepEqual([document.url, document.statusCode], [url, 200], `${url}: redirected or failed`);
  const protocol = PROTOCOL === 'h2' ? 'h2' : 'http/1.1';
  assert.equal(document.protocol, protocol, `${url}: served over ${document.protocol}`);
  assert.match(lhr.audits['visible-text'].details.text, text, `${url}: does not show ${text}`);
  const value = (id) => {
    const found = lhr.audits[id]?.numericValue;
    assert.equal(typeof found, 'number', `${url}: no ${id}: ${lhr.audits[id]?.errorMessage}`);
    return found;
  };
  const element = JSON.stringify(lhr.audits['lcp-breakdown-insight']?.details ?? {}).match(
    /"selector":"((?:[^"\\]|\\.)*)"/,
  );
  return {
    fcpMs: Math.round(value('first-contentful-paint')),
    lcpMs: Math.round(value('largest-contentful-paint')),
    cls: Math.round(value('cumulative-layout-shift') * 1000) / 1000,
    tbtMs: Math.round(value('total-blocking-time')),
    transferKB: Math.round(value('total-byte-weight') / 1024),
    score: Math.round(lhr.categories.performance.score * 100),
    lcpElement: element ? JSON.parse(`"${element[1]}"`) : null,
    lcpParts: Object.fromEntries(
      (lhr.audits['lcp-breakdown-insight']?.details?.items?.[0]?.items ?? []).map((part) => [
        part.subpart,
        Math.round(part.duration),
      ]),
    ),
    load: load(),
  };
}

async function measure(dir, browser, target) {
  await preflight(browser, target);
  const runs = [];
  for (let i = 0; i < RUNS; i += 1) {
    runs.push(await audit(dir, target));
    const { lcpElement: _element, lcpParts: _parts, ...brief } = runs[i];
    console.log(`${target.name} run ${i + 1}: ${JSON.stringify(brief)}`);
  }
  const mid = Object.fromEntries(
    ['fcpMs', 'lcpMs', 'cls', 'tbtMs', 'score'].map((key) => [
      key,
      median(runs.map((r) => r[key])),
    ]),
  );
  const over = target.budgeted ? mid.lcpMs > BUDGET.lcpMs || mid.cls > BUDGET.cls : null;
  return { page: target.name, url: target.url, budgeted: target.budgeted, over, median: mid, runs };
}

async function main() {
  await requireStack();
  const dir = await mkdtemp(join(tmpdir(), 'measure-lh-'));
  const browser = await chromium.launch({ executablePath: CHROME });
  let account;
  let proxy;
  const pages = [];
  try {
    proxy = PROTOCOL === 'h2' ? await startProxy(dir) : null;
    const origin = proxy?.origin ?? BASE;
    console.log(`measuring over ${PROTOCOL === 'h2' ? 'HTTP/2 with TLS' : 'HTTP/1.1'}: ${origin}`);
    account = await createAccount('Олена');
    const wedding = await publish(account);
    const guest = await openLink(wedding.link);
    const forwardedFor = address();
    for (const template of TEMPLATES) {
      await wedding.style(template);
      for (const [name, suffix, text] of [
        ['invitation', '', /Торкніться, щоб відкрити/],
        ['answer form', '/rsvp', /Надіслати відповідь/],
      ]) {
        pages.push(
          await measure(dir, browser, {
            name: `${name}, ${template}`,
            url: `${origin}${guest.path}${suffix}`,
            text,
            cookies: guest.cookies,
            forwardedFor,
            budgeted: true,
          }),
        );
      }
    }
    for (const [path, text] of [
      [
        '/uk',
        new RegExp(
          landing.hero.title.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'),
        ),
      ],
      ['/pl/pricing', /Cennik|Ceny/],
    ]) {
      const url = `${origin}${path}`;
      pages.push(
        await measure(dir, browser, {
          name: path,
          url,
          text,
          cookies: [],
          forwardedFor,
          budgeted: false,
        }),
      );
    }
  } finally {
    proxy?.stop();
    await account?.remove();
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }

  console.table(
    pages.map((p) => ({
      page: p.page,
      'LCP ms': p.median.lcpMs,
      CLS: p.median.cls,
      'TBT ms (INP proxy)': p.median.tbtMs,
      score: p.median.score,
      budget: p.over === null ? 'report only' : p.over ? 'MISSED' : 'ok',
    })),
  );
  const missed = pages.some((p) => p.over);
  console.log(missed ? 'OVER BUDGET' : 'within budget', JSON.stringify(BUDGET), PROTOCOL);
  await writeResult('lighthouse', {
    at: new Date().toISOString(),
    lighthouse: VERSION,
    base: BASE,
    protocol: PROTOCOL,
    budget: BUDGET,
    missed,
    pages,
  });
  process.exitCode = missed ? 1 : 0;
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}

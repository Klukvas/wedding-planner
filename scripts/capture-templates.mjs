// Recaptures the renders of the eight invitation templates in design/templates/, with fictional
// names and a drawn photograph. Needs the local stack; it rewrites the demo data and puts it back
// when it ends.
//   WP_SLOT=0 pnpm e2e --serve                              (in another terminal)
//   WP_SLOT=0 pnpm exec tsx scripts/capture-templates.mjs
// Environment: WP_SLOT (0), BASE_URL, DATABASE_URL (default: the e2e database of the slot),
// OUT_DIR (design/templates), ONLY (e.g. "olive,photo").
/* global document */
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { chromium } from '@playwright/test';
import { fromRoot, loadRootEnv } from '@wp/config/paths';
import { TEMPLATE_KEYS } from '@wp/core/contracts/site';
import { createDb } from '@wp/db';
import { loadConfig } from '../apps/api/src/config/env.js';
import { DEMO_PASSWORD, DEMO_USERS, writeSynthetic } from './synthetic/write.js';

loadRootEnv();
const SLOT = Number(process.env.WP_SLOT ?? 0);
const BASE = process.env.BASE_URL ?? `http://localhost:${3000 + 10 * SLOT}`;
const DATABASE =
  process.env.DATABASE_URL ?? `postgresql://wedding:wedding@127.0.0.1:5432/wedding_${SLOT}_e2e`;
const local = (url) => ['localhost', '127.0.0.1'].includes(new URL(url).hostname);
if (process.env.NODE_ENV === 'production' || !local(BASE) || !local(DATABASE)) {
  throw new Error('Synthetic data must never be written to production');
}

const OUT = process.env.OUT_DIR ?? fromRoot('design/templates');
const TEMPLATES = process.env.ONLY?.split(',') ?? TEMPLATE_KEYS;
// sharp is a dependency of the API, not of the root.
const sharp = createRequire(fromRoot('apps/api/package.json'))('sharp');

const WEDDING = 'syn-w1';
const HOUSEHOLD = 'syn-w1-h001';
const VARIANTS = [
  { suffix: 'uk', locale: 'uk', partners: ['Олена', 'Тарас'] },
  {
    suffix: 'uk-long',
    locale: 'uk',
    partners: [
      'Олександра-Вікторія Григоренко-Білозерська',
      'Максиміліан Перепелиця-Новоградський',
    ],
  },
  {
    suffix: 'pl-long',
    locale: 'pl',
    partners: [
      'Aleksandra-Michalina Brzęczyszczykiewicz',
      'Krzysztof Grzegorz Szczebrzeszyński-Wąsowicz',
    ],
  },
];
const WITH_PHOTO = { suffix: 'with-photo', locale: 'uk', partners: ['Марія', 'Андрій'] };

/** Two drawn people in a field, with the faces at a known point for the crop. */
function photograph() {
  const [width, height, radius] = [1600, 1067, 117];
  const focus = { x: 0.5, y: 0.42 };
  const [cx, cy] = [focus.x * width, focus.y * height];
  const person = (x, y, hair, clothes) => `
    <path d="M${x - radius * 1.9} ${y + radius * 4.2} Q${x - radius * 1.7} ${y + radius * 1.1} ${x} ${y + radius * 1.2} Q${x + radius * 1.7} ${y + radius * 1.1} ${x + radius * 1.9} ${y + radius * 4.2}Z" fill="${clothes}"/>
    <circle cx="${x}" cy="${y - radius * 0.12}" r="${radius * 1.14}" fill="${hair}"/>
    <circle cx="${x}" cy="${y}" r="${radius}" fill="#e2b89a"/>
    <circle cx="${x - radius * 0.36}" cy="${y - radius * 0.08}" r="${radius * 0.09}" fill="#2a2320"/>
    <circle cx="${x + radius * 0.36}" cy="${y - radius * 0.08}" r="${radius * 0.09}" fill="#2a2320"/>
    <path d="M${x - radius * 0.35} ${y + radius * 0.38} q${radius * 0.35} ${radius * 0.28} ${radius * 0.7} 0" stroke="#8a3a30" stroke-width="${radius * 0.07}" fill="none"/>`;
  const bushes = Array.from(
    { length: 14 },
    (_, i) =>
      `<circle cx="${(i * width) / 13}" cy="${height * (0.64 + ((i * 7) % 5) / 60)}" r="${width * 0.055}" fill="#66734e"/>`,
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9c4c9"/><stop offset=".62" stop-color="#d9c3a3"/><stop offset="1" stop-color="#4f5c3d"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#sky)"/>${bushes}
    <rect y="${height * 0.66}" width="100%" height="${height * 0.34}" fill="#5c6844"/>
    ${person(cx - radius * 0.85, cy, '#4a2e22', '#efe9de')}
    ${person(cx + radius * 1.05, cy - radius * 0.2, '#241f1c', '#2b3340')}</svg>`;
  return { focus, jpeg: sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer() };
}

/** The couple's API client; the pages of the guest live in other contexts. */
async function signIn(browser) {
  const context = await browser.newContext({ baseURL: BASE });
  const call = async (method, path, options = {}) => {
    const csrf = (await context.cookies()).find((c) => c.name.endsWith('wp_csrf'))?.value;
    const response = await context.request.fetch(`/api/v1${path}`, {
      method,
      ...options,
      headers: { origin: BASE, ...(csrf ? { 'x-csrf-token': csrf } : {}) },
    });
    if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()}`);
    return response.json().catch(() => null);
  };
  await call('POST', '/auth/login', {
    data: { email: DEMO_USERS.couple.email, password: DEMO_PASSWORD },
  });
  const patch = async (data) => {
    const { version } = await call('GET', `/weddings/${WEDDING}/site`);
    return call('PATCH', `/weddings/${WEDDING}/site`, { data: { version, ...data } });
  };
  return { call, patch };
}

/** A guest window that has followed the personal link and opened the envelope. */
async function openGuest(browser, link, householdPublicId, device) {
  const context = await browser.newContext({
    baseURL: BASE,
    reducedMotion: 'reduce',
    ...device.options,
  });
  await context.addCookies([
    { name: `wp_env_${householdPublicId}`, value: '1', url: `${BASE}/g/` },
  ]);
  const page = await context.newPage();
  await page.goto(link);
  return { context, page, name: device.name, path: new URL(page.url()).pathname };
}

async function shoot(window, template, variant) {
  const { context, page, path, name } = window;
  await context.addCookies([{ name: 'wp_locale', value: variant.locale, url: BASE }]);
  await page.goto(path, { waitUntil: 'networkidle' });
  await page.locator(`[data-template="${template}"] article`).first().waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
  });
  await page.waitForTimeout(150);
  await sharp(await page.screenshot())
    .png({ palette: true, quality: 90, effort: 10 })
    .toFile(`${OUT}/${template}-${name}-${variant.suffix}.png`);
}

const DEVICES = [
  {
    name: 'phone',
    options: {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1.5,
      isMobile: true,
      hasTouch: true,
    },
  },
  { name: 'desktop', options: { viewport: { width: 1280, height: 800 } } },
];

const keyring = loadConfig().inviteKeyring;
const db = createDb({ url: DATABASE });
const browser = await chromium.launch();
const started = Date.now();
try {
  await writeSynthetic(db, keyring);
  await mkdir(OUT, { recursive: true });
  const couple = await signIn(browser);
  // The server's own secret signs the link, so the script needs none of the stack's secrets.
  const { url } = await couple.call(
    'POST',
    `/weddings/${WEDDING}/households/${HOUSEHOLD}/invite-link/reissue`,
  );
  const { publicId } = await db.household.findUniqueOrThrow({ where: { id: HOUSEHOLD } });
  const link = `${BASE}${new URL(url).pathname}`;
  const windows = await Promise.all(
    DEVICES.map((device) => openGuest(browser, link, publicId, device)),
  );
  const rename = ({ partners: [partner1Name, partner2Name] }) =>
    db.wedding.update({ where: { id: WEDDING }, data: { partner1Name, partner2Name } });
  // The names and the template belong to the wedding: only the two devices run side by side.
  const capture = (template, variant) =>
    Promise.all(windows.map((window) => shoot(window, template, variant)));

  for (const variant of VARIANTS) {
    await rename(variant);
    for (const template of TEMPLATES) {
      await couple.patch({ templateKey: template });
      await capture(template, variant);
    }
    console.log(`${variant.suffix}: ${Math.round((Date.now() - started) / 1000)} s`);
  }

  if (TEMPLATES.includes('photo')) {
    await couple.patch({ templateKey: 'photo' });
    const { focus, jpeg } = photograph();
    const site = await couple.call('POST', `/weddings/${WEDDING}/site/media`, {
      multipart: {
        target: 'hero',
        file: { name: 'couple.jpg', mimeType: 'image/jpeg', buffer: await jpeg },
      },
    });
    await couple.patch({ focus: { [site.media.slots.hero.id]: focus } });
    await rename(WITH_PHOTO);
    await capture('photo', WITH_PHOTO);
  }
  console.log(`done in ${Math.round((Date.now() - started) / 1000)} s`);
} finally {
  await browser.close();
  await writeSynthetic(db, keyring);
  await db.$disconnect();
}

// Recaptures the product shots of the public pages on demo data, in each language.
// Needs a production build, API and web running on this checkout; it rewrites the demo data and
// puts it back when it ends.
//   pnpm exec tsx scripts/capture-landing.mjs
// Environment: BASE_URL, OUT_DIR (default: the shots the pages import), ONLY (e.g. "uk,en").
/* global document */
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { chromium } from '@playwright/test';
import { fromRoot, loadRootEnv } from '@wp/config/paths';
import { databaseUrl, webOrigin } from '@wp/config/runtime';
import { TEMPLATE_KEYS } from '@wp/core/contracts/site';
import { deriveLinkToken } from '@wp/core/tokens';
import { createDb } from '@wp/db';
import { loadConfig } from '../apps/api/src/config/env.js';
import { FIRST_NAMES, LONG_NAMES, SURNAMES } from './synthetic/names.js';
import { DEMO_PASSWORD, DEMO_USERS, writeSynthetic, writeWedding } from './synthetic/write.js';

loadRootEnv();
if (process.env.NODE_ENV === 'production') {
  throw new Error('Synthetic data must never be written to production');
}

const BASE = process.env.BASE_URL ?? webOrigin();
const OUT = process.env.OUT_DIR ?? fromRoot('apps/web/src/components/landing/shots');
const LOCALES = (process.env.ONLY ?? 'uk,pl,en').split(',');
// sharp is a dependency of the API, not of the root.
const sharp = createRequire(fromRoot('apps/api/package.json'))('sharp');

const COPY = {
  uk: {
    names: FIRST_NAMES.uk,
    surnames: SURNAMES.uk,
    long: LONG_NAMES[0],
    family: (surname) => `Родина: ${surname}`,
    banquet: 'Садиба «Яблуневий сад»',
    afterparty: 'Тераса над рікою',
    address: ['площа Ринок, 1', 'вулиця Садова, 12'],
    elements: { stage: 'Сцена', dance_floor: 'Танцмайданчик', bar: 'Бар' },
    studio: 'Студія «Квітень»',
    organizer: 'Марта Савицька',
    weddings: [
      ['Катерина', 'Максим', 'Київ'],
      ['Соломія', 'Остап', 'Луцьк'],
      ['Дарина', 'Роман', 'Тернопіль'],
      ['Юлія', 'Богдан', 'Ужгород'],
      ['Надія', 'Андрій', 'Чернівці'],
    ],
    note: ['Алергія на горіхи', 'Без глютену', 'Непереносимість лактози', 'Без свинини'],
    message: 'Дякуємо за запрошення. Дуже чекаємо на свято.',
  },
  pl: {
    names: FIRST_NAMES.pl,
    surnames: SURNAMES.pl,
    long: LONG_NAMES[1],
    family: (surname) => `Rodzina: ${surname}`,
    banquet: 'Dworek „Jabłoniowy Sad”',
    afterparty: 'Taras nad rzeką',
    address: ['Rynek Główny 1', 'ulica Sadowa 12'],
    elements: { stage: 'Scena', dance_floor: 'Parkiet', bar: 'Bar' },
    studio: 'Studio „Kwiecień”',
    organizer: 'Marta Sawicka',
    weddings: [
      ['Katarzyna', 'Michał', 'Wrocław'],
      ['Aleksandra', 'Paweł', 'Gdańsk'],
      ['Magdalena', 'Adam', 'Poznań'],
      ['Weronika', 'Marek', 'Lublin'],
      ['Natalia', 'Dawid', 'Łódź'],
    ],
    note: ['Alergia na orzechy', 'Bez glutenu', 'Nietolerancja laktozy', 'Bez wieprzowiny'],
    message: 'Dziękujemy za zaproszenie. Nie możemy się doczekać.',
  },
  en: {
    names: {
      male: 'Oliver Harry George Noah Arthur Leo Oscar Henry Thomas William Jack Edward'.split(' '),
      female: 'Olivia Amelia Isla Ava Ella Grace Freya Lily Emily Alice Florence Rose'.split(' '),
    },
    surnames: 'Smith Jones Taylor Brown Wilson Evans Thomas Roberts Walker Wright Hughes Green'
      .split(' ')
      .map((name) => [name, name]),
    long: { first: 'Alexandra-Victoria', last: 'Fitzgerald-Worthington' },
    family: (surname) => `${surname} family`,
    banquet: 'Orchard House',
    afterparty: 'Riverside terrace',
    address: ['1 Market Square', '12 Orchard Lane'],
    elements: { stage: 'Stage', dance_floor: 'Dance floor', bar: 'Bar' },
    studio: 'April Studio',
    organizer: 'Martha Bennett',
    weddings: [
      ['Emma', 'Daniel', 'Bristol'],
      ['Grace', 'Henry', 'York'],
      ['Alice', 'George', 'Bath'],
      ['Florence', 'Jack', 'Leeds'],
      ['Ella', 'Thomas', 'Oxford'],
    ],
    note: ['Nut allergy', 'Gluten free', 'Lactose intolerant', 'No pork'],
    message: 'Thank you for the invitation. We cannot wait.',
  },
};

const GROUP_NAMES = {
  'Родина нареченої': ['Родина нареченої', 'Rodzina panny młodej', 'Bride’s family'],
  'Родина нареченого': ['Родина нареченого', 'Rodzina pana młodego', 'Groom’s family'],
  Університет: ['Університет', 'Studia', 'University'],
  Робота: ['Робота', 'Praca', 'Work'],
  'Друзі з Польщі': ['Друзі дитинства', 'Przyjaciele z dzieciństwa', 'School friends'],
  Спорт: ['Спорт', 'Sport', 'Sport'],
  'Спільні друзі': ['Спільні друзі', 'Wspólni znajomi', 'Friends of both'],
};

const EXTRA = ['2027-08-07', '2027-08-21', '2027-10-02'];

/** Extra weddings go first: a studio cannot be deleted while they are linked to it. */
async function reset(db, keyring) {
  await db.wedding.deleteMany({
    where: { id: { in: EXTRA.map((_, offset) => `syn-w${4 + offset}`) } },
  });
  await writeSynthetic(db, keyring);
}

/** The same family keeps the same surname, and everyone keeps their gender. */
function renamer(locale) {
  const copy = COPY[locale];
  return (guest) => {
    if (LONG_NAMES.some((long) => long.first === guest.firstName)) return copy.long;
    for (const source of ['uk', 'pl']) {
      for (const gender of ['male', 'female']) {
        const first = FIRST_NAMES[source][gender].indexOf(guest.firstName);
        if (first < 0) continue;
        const side = gender === 'male' ? 0 : 1;
        const last = SURNAMES[source].findIndex((pair) => pair.includes(guest.lastName));
        return {
          first: copy.names[gender][first % copy.names[gender].length],
          last: copy.surnames[Math.max(last, 0) % copy.surnames.length][side],
        };
      }
    }
    return { first: guest.firstName, last: guest.lastName };
  };
}

async function localise(db, keyring, locale) {
  const copy = COPY[locale];
  const index = ['uk', 'pl', 'en'].indexOf(locale);
  const { sample } = JSON.parse(
    await readFile(fromRoot(`messages/${locale}/landing.json`), 'utf8'),
  );
  await reset(db, keyring);
  // A studio with two weddings looks empty: three more, from the same generator.
  for (const [offset, date] of EXTRA.entries()) {
    const id = `syn-w${4 + offset}`;
    const guests = 30 + offset * 14;
    const spec = { id, partners: ['-', '-'], date, city: '-', guests, seed: 11 + offset };
    await writeWedding(db, spec, keyring);
    await db.weddingStudioLink.create({
      data: { weddingId: id, studioId: 'syn-studio', linkedByUserId: DEMO_USERS.organizer.id },
    });
  }

  await db.wedding.update({
    where: { id: 'syn-w1' },
    data: {
      partner1Name: sample.first,
      partner2Name: sample.second,
      city: sample.city,
      defaultLocale: locale,
    },
  });
  for (const [offset, [first, second, city]] of copy.weddings.entries()) {
    await db.wedding.update({
      where: { id: `syn-w${2 + offset}` },
      data: { partner1Name: first, partner2Name: second, city },
    });
  }
  const venues = { ceremony: sample.venue, banquet: copy.banquet, afterparty: copy.afterparty };
  for (const event of await db.event.findMany({ where: { weddingId: 'syn-w1' } })) {
    const street = copy.address[event.kind === 'ceremony' ? 0 : 1];
    await db.event.update({
      where: { id: event.id },
      data: { venueName: venues[event.kind], address: `${sample.city}, ${street}` },
    });
  }

  const rename = renamer(locale);
  const households = await db.household.findMany({
    where: { weddingId: 'syn-w1' },
    include: { guests: { orderBy: { position: 'asc' } } },
  });
  for (const household of households) {
    const names = household.guests.map(rename);
    for (const [position, guest] of household.guests.entries()) {
      await db.guest.update({
        where: { id: guest.id },
        data: {
          firstName: names[position].first,
          lastName: names[position].last,
          groupName: GROUP_NAMES[guest.groupName]?.[index] ?? null,
          tags: [],
        },
      });
    }
    const [head] = names;
    await db.household.update({
      where: { id: household.id },
      data: {
        preferredLocale: locale,
        name: names.length === 1 ? `${head.first} ${head.last}` : copy.family(head.last),
      },
    });
  }
  const notes = await db.dietaryNote.findMany({ where: { weddingId: 'syn-w1' } });
  for (const [at, note] of notes.entries()) {
    await db.dietaryNote.update({
      where: { guestId: note.guestId },
      data: { text: copy.note[at % copy.note.length], consentLocale: locale },
    });
  }
  await db.householdMessage.updateMany({
    where: { weddingId: 'syn-w1' },
    data: { text: copy.message },
  });
  for (const [kind, text] of Object.entries(copy.elements)) {
    await db.floorElement.updateMany({
      where: { weddingId: 'syn-w1', type: kind },
      data: { text },
    });
  }
  await db.studio.update({ where: { id: 'syn-studio' }, data: { name: copy.studio } });
  const people = {
    couple: `${sample.first} ${copy.surnames[0][1]}`,
    organizer: copy.organizer,
  };
  for (const [role, name] of Object.entries(people)) {
    await db.user.update({ where: { id: DEMO_USERS[role].id }, data: { name, locale } });
  }
}

/** A signed-in (or guest) window of the given size at double density. */
async function open(browser, locale, width, height) {
  const context = await browser.newContext({
    baseURL: BASE,
    viewport: { width, height },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
    isMobile: width < 900,
    hasTouch: width < 900,
  });
  await context.addCookies([{ name: 'wp_locale', value: locale, url: BASE }]);
  const page = await context.newPage();
  const call = async (method, path, data) => {
    const csrf = (await context.cookies()).find((c) => c.name.endsWith('wp_csrf'))?.value;
    const response = await context.request.fetch(`/api/v1${path}`, {
      method,
      data,
      headers: { origin: BASE, ...(csrf ? { 'x-csrf-token': csrf } : {}) },
    });
    if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()}`);
    return response.json().catch(() => null);
  };
  const go = async (path, ready) => {
    await page.goto(path);
    await page.locator(ready).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(700);
  };
  const login = (role) =>
    call('POST', '/auth/login', { email: DEMO_USERS[role].email, password: DEMO_PASSWORD });
  return { context, page, call, go, login };
}

/** AVIF and WebP of one capture, `width` pixels wide when the slot is smaller than the capture. */
async function save(locale, name, png, size) {
  let image = sharp(png);
  if (size) image = image.resize({ ...size, fit: 'cover', position: 'top' });
  const buffer = await image.png().toBuffer();
  await sharp(buffer).avif({ quality: 55 }).toFile(`${OUT}/${locale}/${name}.avif`);
  await sharp(buffer).webp({ quality: 80 }).toFile(`${OUT}/${locale}/${name}.webp`);
}

async function capture(browser, db, keyring, locale) {
  await mkdir(`${OUT}/${locale}`, { recursive: true });
  const narrow = { width: 640 };

  const desk = await open(browser, locale, 1215, 760);
  const pocket = await open(browser, locale, 390, 760);
  const studio = await open(browser, locale, 1215, 900);
  // Three accounts and window sizes that do not touch each other.
  const cabinet = async () => {
    // Full-width slots are 1215 px wide at most: 2430 px at double density.
    await desk.login('couple');

    // The list alone, narrow enough to stay readable in its column.
    await desk.page.setViewportSize({ width: 1040, height: 860 });
    await desk.go('/app/w/syn-w1/guests', 'main [role="row"]');
    const main = await desk.page.locator('main').boundingBox();
    await save(
      locale,
      'guests',
      await desk.page.screenshot({ clip: { x: main.x, y: 0, width: main.width, height: 520 } }),
    );
  };
  const phone = async () => {
    await pocket.login('couple');
    await pocket.go('/app/w/syn-w1/guests', 'main h1');
    await save(locale, 'guests-phone', await pocket.page.screenshot(), narrow);
  };
  const workspace = async () => {
    await studio.login('organizer');
    await studio.go('/studio/weddings', 'main table');
    const table = await studio.page.locator('main table').boundingBox();
    await save(
      locale,
      'studio',
      await studio.page.screenshot({
        clip: { x: 0, y: 0, width: 1215, height: Math.round(table.y + table.height + 32) },
      }),
    );
    await studio.page.setViewportSize({ width: 390, height: 640 });
    await studio.go('/studio/weddings', 'main h1');
    await save(locale, 'studio-phone', await studio.page.screenshot(), narrow);
  };
  await Promise.all([cabinet(), phone(), workspace()]);

  const card = await captureCards(browser, db, keyring, locale, desk);
  for (const window of [desk, pocket, studio, card]) await window.context.close();
}

async function captureCards(browser, db, keyring, locale, desk) {
  // A family with several people who all said yes.
  const families = await db.household.findMany({
    where: { weddingId: 'syn-w1', respondedAt: { not: null } },
    include: { guests: { include: { responses: true } } },
    orderBy: { id: 'asc' },
  });
  const family = families.find(
    (h) =>
      h.guests.length >= 3 &&
      h.guests.every((g) => g.responses.every((r) => r.status === 'attending')),
  );
  const token = deriveLinkToken(keyring, 'invite', `${family.id}-link`, 1);
  const card = await open(browser, locale, 362, 775);
  await card.page.goto(`/i/${token}`);
  const shoot = async (key, name, tokens) => {
    const site = await desk.call('GET', '/weddings/syn-w1/site');
    await desk.call('PATCH', '/weddings/syn-w1/site', {
      version: site.version,
      templateKey: key,
      envelopeEnabled: false,
      ...(tokens ? { tokens } : {}),
    });
    await card.go('/g/syn-w1-public', `[data-template="${key}"] article`);
    const article = card.page.locator(`[data-template="${key}"] article`).first();
    await save(locale, name, await article.screenshot(), { width: 520, height: 1113 });
  };

  // The home page's envelope holds the letter on white paper, while the slider keeps the
  // template's own paper. The paper is set as a couple would set it, through the site settings,
  // and the previous tokens go back before the cards, so they show the template unchanged.
  const before = await desk.call('GET', '/weddings/syn-w1/site');
  try {
    await shoot('letter', 'letter', { ...before.tokens, paper: '#ffffff' });
  } finally {
    const site = await desk.call('GET', '/weddings/syn-w1/site');
    await desk.call('PATCH', '/weddings/syn-w1/site', {
      version: site.version,
      templateKey: before.templateKey,
      tokens: before.tokens,
    });
  }

  for (const key of TEMPLATE_KEYS) await shoot(key, `card-${key}`);
  return card;
}

const config = loadConfig();
const db = createDb({ url: databaseUrl() });
const browser = await chromium.launch();
const started = Date.now();
try {
  for (const locale of LOCALES) {
    await localise(db, config.inviteKeyring, locale);
    await capture(browser, db, config.inviteKeyring, locale);
    console.log(`${locale}: captured after ${Math.round((Date.now() - started) / 1000)} s`);
  }
} finally {
  await browser.close();
  await reset(db, config.inviteKeyring);
  await db.$disconnect();
}

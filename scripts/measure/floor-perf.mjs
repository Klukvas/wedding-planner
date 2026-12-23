// Floor plan performance on 40 tables and 400 named, seated guests (GUESTS), with the CPU slowed 4x.
// Needs a production build running, and the database of this checkout to mark the wedding paid:
//   WP_SLOT=3 BASE_URL=http://localhost:3030 node scripts/measure/floor-perf.mjs
// Environment: CPU_RATE (default 4), RUNS (3), TRACE_DIR (keeps a Chrome trace of the drag).
// Headless Chromium paints without a GPU or a real display, so the numbers are a proxy. Each run
// also drags a dot over two empty canvases, to show what the machine itself can do at that moment.
// CHROME_ARGS passes flags to the browser, e.g. --enable-gpu-rasterization.
// FIXTURE (a file path) keeps the prepared wedding, so that two builds can be compared on the
// same plan by running them in turn.
/* global window, document, requestAnimationFrame, cancelAnimationFrame, MutationObserver */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { chromium } from '@playwright/test';
import { loadRootEnv } from '@wp/config/paths';
import { databaseUrl } from '@wp/config/runtime';
import { createDb } from '@wp/db';

loadRootEnv();
const BASE = process.env.BASE_URL ?? 'http://localhost:3030';
const CPU_RATE = Number(process.env.CPU_RATE ?? 4);
const RUNS = Number(process.env.RUNS ?? 3);
const TRACE_DIR = process.env.TRACE_DIR;
const FIXTURE = process.env.FIXTURE;
const BUDGET = { openMs: 1500, frameP95Ms: 20 };

const TABLES = 40;
const SEATS = 10;
const GUESTS = Number(process.env.GUESTS ?? TABLES * SEATS);
const FIRST = ['Олександр', 'Анастасія', 'Мирослава', 'Святослав', 'Катерина', 'Владислав'];
const LAST = ['Грушевський', 'Коваленко', 'Шевченко', 'Мельниченко', 'Бондаренко', 'Ткачук'];

const browser = await chromium.launch({
  args: (process.env.CHROME_ARGS ?? '').split(' ').filter(Boolean),
});

async function prepare() {
  const context = await browser.newContext({ baseURL: BASE });
  const call = async (method, path, data) => {
    const cookies = await context.cookies();
    const csrf = cookies.find((c) => c.name.endsWith('wp_csrf'))?.value;
    const response = await context.request.fetch(`/api/v1${path}`, {
      method,
      data,
      headers: { origin: BASE, ...(csrf ? { 'x-csrf-token': csrf } : {}) },
    });
    const text = await response.text();
    assert.ok(response.ok(), `${method} ${path}: ${response.status()} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const { user } = await call('POST', '/auth/register', {
    email: `perf-${Date.now()}@example.test`,
    password: 'correct-horse-battery',
    name: 'Perf',
    locale: 'uk',
  });
  const wedding = await call('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10),
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [{ kind: 'banquet', startTime: '17:00' }],
  });
  // Forty tables are far beyond the free plan.
  const db = createDb({ url: databaseUrl() });
  try {
    await db.payment.create({
      data: {
        weddingId: wedding.id,
        userId: user.id,
        planKey: 'couple_full',
        interval: 'once',
        currency: 'UAH',
        amountMinor: 99900,
        status: 'paid',
        provider: 'fake',
        requestId: `perf-${wedding.id}`,
      },
    });
  } finally {
    await db.$disconnect();
  }
  for (let household = 0; household < GUESTS / SEATS; household += 1) {
    await call('POST', `/weddings/${wedding.id}/households`, {
      name: `Родина ${household + 1}`,
      guests: Array.from({ length: SEATS }, (_, i) => ({
        firstName: FIRST[(household + i) % FIRST.length],
        lastName: LAST[(household * 3 + i) % LAST.length],
      })),
    });
  }
  const { events } = await call('GET', `/weddings/${wedding.id}/events`);
  const base = `/weddings/${wedding.id}/events/${events[0].id}`;
  await call('PUT', `${base}/floor`, { widthCm: 3200, heightCm: 2000, gridCm: 20 });
  for (let i = 0; i < TABLES; i += 1) {
    await call('POST', `${base}/floor/elements`, {
      type: 'round',
      x: 260 + (i % 8) * 380,
      y: 260 + Math.floor(i / 8) * 360,
      seatCount: SEATS,
      tableLabel: String(i + 1),
    });
  }
  const { elements, guests } = await call('GET', `${base}/floor`);
  const ops = guests.map((guest, i) => ({
    guestId: guest.id,
    expect: null,
    to: { elementId: elements[Math.floor(i / SEATS)].id, seatIndex: i % SEATS },
  }));
  for (let at = 0; at < ops.length; at += 100) {
    await call('POST', `${base}/seating/batch`, { ops: ops.slice(at, at + 100) });
  }
  const payload = await call('GET', `${base}/floor`);
  assert.equal(payload.elements.length, TABLES);
  assert.equal(payload.assignments.filter((a) => a.seat).length, GUESTS);
  const state = await context.storageState();
  await context.close();
  return { url: `/app/w/${wedding.id}/seating`, state, table: payload.elements[0] };
}

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const round = (value) => Math.round(value * 10) / 10;

/** Frame intervals while a function moves the mouse. */
async function frames(page, move) {
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = (now) => {
      window.__frames.push(now - last);
      last = now;
      window.__ticking = requestAnimationFrame(tick);
    };
    window.__ticking = requestAnimationFrame(tick);
  });
  await move();
  const all = await page.evaluate(() => {
    cancelAnimationFrame(window.__ticking);
    return window.__frames;
  });
  return all.slice(1);
}

/** A hand moving for about three seconds, one event every 8 ms whether or not frames keep up. */
async function sweep(cdp, from, pointer) {
  const send = (type, x, y, extra = {}) =>
    cdp.send('Input.dispatchMouseEvent', { type, x, y, ...pointer, ...extra });
  await send('mouseMoved', from.x, from.y, { button: 'none', buttons: 0 });
  await send('mousePressed', from.x, from.y, { clickCount: 1 });
  const sent = [];
  for (let i = 1; i <= 360; i += 1) {
    const angle = (i / 180) * Math.PI * 2;
    sent.push(
      send('mouseMoved', from.x + Math.sin(angle) * 220, from.y + (1 - Math.cos(angle)) * 110),
    );
    await new Promise((done) => setTimeout(done, 8));
  }
  await Promise.all(sent);
  await send('mouseReleased', from.x, from.y, { clickCount: 1 });
}

/** The least work a moving picture can be: one dot on the upper of two plan-sized canvases. */
async function baseline() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
  await page.setContent(
    '<body style="margin:0">' +
      '<canvas width="1180" height="820" style="position:absolute"></canvas>'.repeat(2),
  );
  await page.evaluate(() => {
    const [lower, upper] = document.querySelectorAll('canvas');
    lower.getContext('2d').fillRect(100, 100, 900, 600);
    const top = upper.getContext('2d');
    let queued = false;
    upper.addEventListener('pointermove', (event) => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        top.clearRect(0, 0, 1180, 820);
        top.beginPath();
        top.arc(event.offsetX, event.offsetY, 60, 0, Math.PI * 2);
        top.fill();
      });
    });
  });
  const times = await frames(page, () =>
    sweep(cdp, { x: 500, y: 300 }, { button: 'left', buttons: 1 }),
  );
  await context.close();
  return times;
}

async function measure({ url, state, table }, run) {
  const context = await browser.newContext({
    baseURL: BASE,
    storageState: state,
    viewport: { width: 1440, height: 900 },
  });
  await context.addCookies([{ name: 'wp_locale', value: 'uk', url: BASE }]);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
  await page.addInitScript(() => {
    // Two frames after something appears it is certainly on the screen.
    const after = (name) =>
      requestAnimationFrame(() => requestAnimationFrame(() => (window[name] = performance.now())));
    const seen = {};
    new MutationObserver(() => {
      const preview = document.querySelector('[data-testid="plan-preview"]');
      if (!seen.visible && preview?.getClientRects().length) {
        seen.visible = true;
        after('__visibleMs');
      }
      if (!seen.open && document.querySelector('[data-testid="floor-canvas"][data-painted]')) {
        seen.open = true;
        after('__openMs');
      }
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__openMs, null, { timeout: 60_000 });
  const { openMs, visibleMs } = await page.evaluate(() => ({
    openMs: window.__openMs,
    visibleMs: Math.min(window.__visibleMs ?? window.__openMs, window.__openMs),
  }));
  await page.waitForSelector('[data-testid="floor-canvas"][data-view]');
  await page.waitForTimeout(800);

  const canvas = page.getByTestId('floor-canvas');
  const view = async () => {
    const [scale, x, y] = (await canvas.getAttribute('data-view')).split(',').map(Number);
    return { scale, x, y };
  };
  const box = await canvas.boundingBox();
  const at = async (element) => {
    const v = await view();
    return { x: box.x + v.x + element.x * v.scale, y: box.y + v.y + element.y * v.scale };
  };
  // Zoomed until names are drawn, which is the expensive case.
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.keyboard.down('Control');
  for (let i = 0; i < 12 && (await view()).scale < 0.57; i += 1) {
    await page.mouse.wheel(0, -60);
    await page.waitForTimeout(250);
  }
  await page.keyboard.up('Control');
  await page.waitForTimeout(600);
  const { scale } = await view();
  // Pan so that the first table is under the hand, away from the edges.
  const start = await at(table);
  await page.mouse.move(centre.x, centre.y);
  await page.mouse.wheel(start.x - (box.x + 360), start.y - (box.y + 220));
  await page.waitForTimeout(600);
  const grab = await at(table);

  if (TRACE_DIR && run === 0) {
    await mkdir(TRACE_DIR, { recursive: true });
    await browser.startTracing(page, { path: `${TRACE_DIR}/floor-drag.json` });
  }
  const drag = await frames(page, () => sweep(cdp, grab, { button: 'left', buttons: 1 }));
  if (TRACE_DIR && run === 0) await browser.stopTracing();
  if (TRACE_DIR && run === 0) await page.screenshot({ path: `${TRACE_DIR}/floor-perf.png` });
  await page.waitForTimeout(800);
  const pan = await frames(page, () => sweep(cdp, centre, { button: 'middle', buttons: 4 }));

  await context.close();
  return { openMs, visibleMs, scale, drag, pan };
}

async function fixtureOf() {
  const saved = FIXTURE && (await readFile(FIXTURE, 'utf8').catch(() => null));
  if (saved) return JSON.parse(saved);
  console.log(`preparing ${TABLES} tables and ${GUESTS} seated guests`);
  const made = await prepare();
  if (FIXTURE) await writeFile(FIXTURE, JSON.stringify(made));
  return made;
}

try {
  const fixture = await fixtureOf();
  const results = [];
  for (let run = 0; run < RUNS; run += 1) {
    const result = await measure(fixture, run);
    const empty = await baseline();
    const summary = {
      run: run + 1,
      visibleMs: Math.round(result.visibleMs),
      openMs: Math.round(result.openMs),
      zoom: round(result.scale),
      dragFrames: result.drag.length,
      dragP50: round(percentile(result.drag, 50)),
      dragP95: round(percentile(result.drag, 95)),
      dragMax: round(Math.max(...result.drag)),
      panP95: round(percentile(result.pan, 95)),
      emptyPageP95: round(percentile(empty, 95)),
      load: round(loadavg()[0]),
    };
    console.log(JSON.stringify(summary));
    results.push(summary);
  }
  const median = (key) =>
    percentile(
      results.map((r) => r[key]),
      50,
    );
  const verdict = {
    cpuRate: CPU_RATE,
    visibleMs: median('visibleMs'),
    openMs: median('openMs'),
    dragP95: median('dragP95'),
    dragP50: median('dragP50'),
    panP95: median('panP95'),
    emptyPageP95: median('emptyPageP95'),
  };
  console.log('median', JSON.stringify(verdict));
  // "visibleMs" is the plan on screen (drawn by the server), "openMs" the canvas ready to edit.
  const over = verdict.visibleMs > BUDGET.openMs || verdict.dragP95 > BUDGET.frameP95Ms;
  if (verdict.openMs > BUDGET.openMs) {
    console.log(`note: the editable canvas took ${verdict.openMs} ms`);
  }
  console.log(over ? 'OVER BUDGET' : 'within budget', JSON.stringify(BUDGET));
  process.exitCode = over ? 1 : 0;
} finally {
  await browser.close();
}

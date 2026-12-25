// Seating editor smoke test: dragging a table, seating by tap and drag, undo, two editors.
// Needs the running app: BASE_URL=http://localhost:3030 node e2e/seating/smoke.mjs
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:3030';
const SHOTS = process.env.SHOTS_DIR;
/** Distance from the centre of a 180 cm round table to its first chair. */
const CHAIR_RADIUS = 118;
/** How far a dragged table may land from the pointer: one 20 cm grid step. */
const DROP_TOLERANCE_CM = 20;
/** One drag in the steps that make two in a row. */
const DRAG_STEP_CM = 200;
const password = 'correct-horse-battery';
const email = `smoke-${Date.now()}@example.test`;

const step = async (name, run) => {
  const started = Date.now();
  await run();
  console.log(`ok  ${name} (${Date.now() - started} ms)`);
};

async function session(browser, options, credentials) {
  const context = await browser.newContext({ baseURL: BASE, ...options });
  await context.addCookies([{ name: 'wp_locale', value: 'uk', url: BASE }]);
  const call = async (method, path, data, headers = {}) => {
    const cookies = await context.cookies();
    const csrf = cookies.find((c) => c.name.endsWith('wp_csrf'))?.value;
    const response = await context.request.fetch(`/api/v1${path}`, {
      method,
      data,
      headers: { origin: BASE, ...(csrf ? { 'x-csrf-token': csrf } : {}), ...headers },
    });
    const text = await response.text();
    assert.ok(response.ok(), `${method} ${path}: ${response.status()} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  if (credentials.register) {
    await call('POST', '/auth/register', { email, password, name: 'Smoke', locale: 'uk' });
  } else await call('POST', '/auth/login', { email, password });
  return { context, call };
}

/** One wedding with a dinner, four households and three round tables. */
async function prepare(call) {
  const date = new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10);
  const wedding = await call('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date,
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [{ kind: 'banquet', startTime: '17:00' }],
  });
  const households = [
    ['Коваленки', ['Марія', 'Іван', 'Софія']],
    ['Шевчуки', ['Оксана', 'Петро']],
    ['Мельники', ['Ганна', 'Юрій']],
    ['Бондар', ['Лев']],
  ];
  for (const [name, people] of households) {
    await call('POST', `/weddings/${wedding.id}/households`, {
      name,
      guests: people.map((firstName) => ({ firstName, lastName: name })),
    });
  }
  const { events } = await call('GET', `/weddings/${wedding.id}/events`);
  const base = `/weddings/${wedding.id}/events/${events[0].id}/floor`;
  await call('PUT', base, { widthCm: 1600, heightCm: 1000, gridCm: 20 });
  for (const [i, x] of [400, 800, 1200].entries()) {
    await call('POST', `${base}/elements`, { type: 'round', x, y: 500, tableLabel: `${i + 1}` });
  }
  return { wedding, base, url: `/app/w/${wedding.id}/seating` };
}

async function openPlan(page, url) {
  await page.goto(url);
  await page.waitForSelector('[data-testid="floor-canvas"][data-ready="true"][data-view]');
  await page.waitForTimeout(250);
}

/** Where a point of the plan, in centimetres, is on the screen. */
async function screenPoint(page, x, y) {
  const canvas = page.getByTestId('floor-canvas');
  const [scale, ox, oy] = (await canvas.getAttribute('data-view')).split(',').map(Number);
  const box = await canvas.boundingBox();
  return { x: box.x + ox + x * scale, y: box.y + oy + y * scale };
}

function assertNear(actual, expected, label) {
  const off = Math.max(Math.abs(actual.x - expected.x), Math.abs(actual.y - expected.y));
  assert.ok(
    off <= DROP_TOLERANCE_CM,
    `${label}: at ${actual.x},${actual.y}, expected ${expected.x},${expected.y}`,
  );
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

const saved = (page) =>
  page.waitForSelector('[data-testid="save-status"][data-state="saved"]', { state: 'attached' });
const shot = async (page, name) => {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const browser = await chromium.launch();
const problems = [];
const watch = (page) => {
  page.on('pageerror', (error) => problems.push(String(error)));
  page.on('console', (message) => {
    // A refused stale change is the point of the conflict step.
    if (message.type() === 'error' && !message.text().includes('409')) {
      problems.push(message.text());
    }
  });
};

try {
  const desktop = { viewport: { width: 1440, height: 900 } };
  const first = await session(browser, desktop, { register: true });
  const { base, url } = await prepare(first.call);
  const page = await first.context.newPage();
  watch(page);

  const floor = () => first.call('GET', base);
  const tableAt = async (label) => (await floor()).elements.find((e) => e.tableLabel === label);
  const seatedNames = async () => {
    const payload = await floor();
    const names = new Map(payload.guests.map((g) => [g.id, g.firstName]));
    return payload.assignments
      .filter((a) => a.seat)
      .map((a) => names.get(a.guestId))
      .sort();
  };

  await openPlan(page, url);

  await step('drag a table, undo and redo', async () => {
    const before = await tableAt('1');
    const from = await screenPoint(page, before.x, before.y);
    const to = await screenPoint(page, before.x + 100, before.y - 200);
    await drag(page, from, to);
    await saved(page);
    const moved = await tableAt('1');
    assert.ok(Math.abs(moved.x - before.x - 100) <= 20, `x ${before.x} -> ${moved.x}`);
    assert.ok(Math.abs(moved.y - before.y + 200) <= 20, `y ${before.y} -> ${moved.y}`);
    await shot(page, 'smoke-moved');
    await page.keyboard.press('Control+z');
    await saved(page);
    await page.waitForTimeout(300);
    assert.deepEqual([(await tableAt('1')).x, (await tableAt('1')).y], [before.x, before.y]);
    await page.keyboard.press('Control+Shift+z');
    await saved(page);
    await page.waitForTimeout(300);
    assert.equal((await tableAt('1')).x, moved.x);
    await page.keyboard.press('Control+z');
    await saved(page);
    await page.keyboard.press('Escape');
  });

  await step('seat by chair, then by guest and table', async () => {
    const table = await tableAt('1');
    const chair = await screenPoint(page, table.x, table.y - CHAIR_RADIUS);
    await page.mouse.click(chair.x, chair.y);
    await page.getByRole('button', { name: 'Посадити: Лев Бондар' }).click();
    await saved(page);
    await page.waitForTimeout(300);
    assert.deepEqual(await seatedNames(), ['Лев']);
    await page.getByRole('button', { name: 'Назад до гостей' }).click();

    await page.getByRole('button', { name: 'Посадити: Оксана Шевчуки' }).click();
    const second = await tableAt('2');
    const top = await screenPoint(page, second.x, second.y);
    await page.mouse.click(top.x, top.y);
    await saved(page);
    await page.waitForTimeout(300);
    assert.deepEqual(await seatedNames(), ['Лев', 'Оксана']);
  });

  await step('drag a guest and a household onto tables', async () => {
    const third = await tableAt('3');
    const row = await page.getByRole('button', { name: 'Посадити: Петро Шевчуки' }).boundingBox();
    await drag(
      page,
      { x: row.x + 40, y: row.y + row.height / 2 },
      await screenPoint(page, third.x, third.y - CHAIR_RADIUS),
    );
    await saved(page);
    await page.getByRole('button', { name: 'Посадити разом' }).first().click();
    const top = await screenPoint(page, third.x, third.y);
    await page.mouse.click(top.x, top.y);
    await saved(page);
    await page.waitForTimeout(400);
    assert.equal((await seatedNames()).length, 6);
    await shot(page, 'smoke-seated');
  });

  await step('undo a seating', async () => {
    await page.keyboard.press('Control+z');
    await saved(page);
    await page.waitForTimeout(400);
    assert.equal((await seatedNames()).length, 3);
  });

  await step('two editors: the stale one is told and reloads that table', async () => {
    const other = await session(browser, desktop, { register: false });
    const stale = await other.context.newPage();
    watch(stale);
    // Cut off its polling so that it cannot learn of the change before it acts.
    await stale.route('**/floor/changes*', (route) => route.abort());
    await openPlan(stale, url);
    const start = await tableAt('2');
    await drag(
      page,
      await screenPoint(page, start.x, start.y),
      await screenPoint(page, start.x, start.y - 200),
    );
    await saved(page);
    await page.waitForTimeout(300);
    const winner = await tableAt('2');
    assert.notEqual(winner.y, start.y);

    await drag(
      stale,
      await screenPoint(stale, start.x, start.y),
      await screenPoint(stale, start.x + 100, start.y + 200),
    );
    await stale.getByText('Стіл 2 оновлено партнером').first().waitFor();
    await shot(stale, 'smoke-conflict');
    const after = await tableAt('2');
    assert.deepEqual([after.x, after.y], [winner.x, winner.y]);
    // The stale editor now holds the winner's table and can move it.
    await drag(
      stale,
      await screenPoint(stale, winner.x, winner.y),
      await screenPoint(stale, winner.x + 100, winner.y),
    );
    await saved(stale);
    await stale.waitForTimeout(400);
    assert.ok(Math.abs((await tableAt('2')).x - winner.x - 100) <= 20);
    // And the first one hears of it by polling.
    await page.waitForTimeout(3600);
    await other.context.close();
  });

  await step('a guest dropped on nothing: the plan says why', async () => {
    const row = await page.getByRole('button', { name: 'Посадити: Юрій Мельники' }).boundingBox();
    await drag(
      page,
      { x: row.x + 40, y: row.y + row.height / 2 },
      await screenPoint(page, 800, 850),
    );
    await page.getByText('Відпустіть гостя на місце чи стіл.').first().waitFor();
  });

  await step('a selected table: its top chair drags the guest, not the handle', async () => {
    await openPlan(page, url);
    const from = await tableAt('1');
    const centre = await screenPoint(page, from.x, from.y);
    await page.mouse.click(centre.x, centre.y);
    const chair = () => screenPoint(page, from.x, from.y - CHAIR_RADIUS);
    const free = await tableAt('2');
    const top = await chair();
    if ((await floor()).assignments.every((a) => a.seat?.elementId !== from.id)) {
      await page.mouse.click(top.x, top.y);
      await page
        .getByRole('button', { name: /^Посадити: / })
        .first()
        .click();
      await saved(page);
      await page.getByRole('button', { name: 'Назад до гостей' }).click();
    }
    await page.mouse.click(centre.x, centre.y);
    await drag(page, await chair(), await screenPoint(page, free.x, free.y));
    await saved(page);
    await page.waitForTimeout(400);
    const after = await tableAt('1');
    assert.deepEqual([after.w, after.seatCount], [from.w, from.seatCount]);
    // One number field, for the table selected now.
    const second = await screenPoint(page, free.x, free.y);
    await page.mouse.click(second.x, second.y);
    assert.equal(await page.getByTestId('context-bar').getByRole('textbox').count(), 2);
    await page.keyboard.press('Escape');
  });

  await step('leaving offline: the page waits until the change is saved', async () => {
    await openPlan(page, url);
    const start = await tableAt('1');
    await first.context.setOffline(true);
    await drag(
      page,
      await screenPoint(page, start.x, start.y),
      await screenPoint(page, start.x, start.y + 200),
    );
    await page
      .getByRole('link', { name: 'Назад до весілля' })
      .or(page.getByRole('button', { name: 'Назад до весілля' }))
      .first()
      .click();
    await page.getByRole('button', { name: 'Вийти після збереження' }).click();
    assert.ok(page.url().endsWith('/seating'), page.url());
    await first.context.setOffline(false);
    await page.waitForURL((at) => !at.pathname.endsWith('/seating'), { timeout: 30_000 });
    assert.notEqual((await tableAt('1')).y, start.y);
  });

  await step('a table moved offline that the partner moved too: told, theirs stands', async () => {
    const other = await session(browser, desktop, { register: false });
    await openPlan(page, url);
    const start = await tableAt('3');
    await first.context.setOffline(true);
    await drag(
      page,
      await screenPoint(page, start.x, start.y),
      await screenPoint(page, start.x, start.y + 200),
    );
    await other.call(
      'PATCH',
      `${base}/elements/${start.id}`,
      { x: start.x + 100 },
      { 'if-match': `"${start.revision}"` },
    );
    await first.context.setOffline(false);
    await page.getByText('Стіл 3 оновлено партнером').first().waitFor({ timeout: 15_000 });
    const after = await tableAt('3');
    assert.deepEqual([after.x, after.y], [start.x + 100, start.y]);
    await other.context.close();
  });

  await step('a server that is away: one banner, and the edit is saved afterwards', async () => {
    await openPlan(page, url);
    const start = await tableAt('2');
    await page.route(/\/floor/, (route) => route.fulfill({ status: 503, body: 'unavailable' }));
    await drag(
      page,
      await screenPoint(page, start.x, start.y),
      await screenPoint(page, start.x, start.y + 200),
    );
    await page.getByTestId('link-banner').waitFor();
    // Longer than the retries of the first seconds: nothing is given up.
    await page.waitForTimeout(5000);
    await page.getByTestId('link-banner').waitFor();
    assert.equal((await tableAt('2')).y, start.y);
    await page.unroute(/\/floor/);
    await page.getByTestId('link-banner').waitFor({ state: 'detached', timeout: 20_000 });
    await saved(page);
    assert.notEqual((await tableAt('2')).y, start.y);
    // The browser's own report of the answers this step made up.
    problems.splice(0, problems.length, ...problems.filter((text) => !text.includes('503')));
  });

  /** Writes of the plan that never get through, as on a line that drops them. */
  const dropWrites = (target) =>
    target.route(/\/api\/v1\/.*\/(floor|seating)/, (route) =>
      route.request().method() === 'GET' ? route.fallback() : route.abort(),
    );
  const keptInBrowser = (target) =>
    target.waitForFunction(() =>
      Object.keys(globalThis.localStorage).some((key) => key.startsWith('wp-floor:')),
    );
  /** Waits until the page holds the element near a point, by its last unsent move. */
  const keptAt = (target, id, point) =>
    target.waitForFunction(
      ({ id, point, tolerance }) => {
        const storage = globalThis.localStorage;
        const moves = Object.keys(storage)
          .filter((key) => key.startsWith('wp-floor:'))
          .flatMap((key) => JSON.parse(storage.getItem(key)).actions ?? [])
          .flatMap((action) => action.writes)
          .filter((write) => write.kind === 'element' && write.prop === 'position');
        const last = moves.findLast((write) => write.id === id)?.after;
        return (
          last !== undefined &&
          Math.max(Math.abs(last.x - point.x), Math.abs(last.y - point.y)) <= tolerance
        );
      },
      { id, point, tolerance: DROP_TOLERANCE_CM },
    );
  const freshTab = async () => {
    const tab = await first.context.newPage();
    watch(tab);
    await openPlan(tab, url);
    return tab;
  };
  /** Opens the plan again after a closed tab: what it left unsent is made again. */
  const reopen = async () => {
    const tab = await freshTab();
    await tab.getByText('Відновлено незбережені зміни').first().waitFor({ timeout: 15_000 });
    await saved(tab);
    await tab.close();
  };

  await step('a tab closed with two drags unsent: both are saved on the next open', async () => {
    const tab = await freshTab();
    const start = await tableAt('1');
    await dropWrites(tab);
    // Each drag is ten times the tolerance, so one drag cannot pass for both.
    const firstOnly = { x: start.x, y: start.y - DRAG_STEP_CM };
    const moved = { x: start.x + DRAG_STEP_CM, y: start.y - DRAG_STEP_CM };
    await drag(
      tab,
      await screenPoint(tab, start.x, start.y),
      await screenPoint(tab, firstOnly.x, firstOnly.y),
    );
    // The second drag starts where the first one put the table, so it must have landed.
    await keptAt(tab, start.id, firstOnly);
    await tab.keyboard.press('Escape');
    await drag(
      tab,
      await screenPoint(tab, firstOnly.x, firstOnly.y),
      await screenPoint(tab, moved.x, moved.y),
    );
    await keptInBrowser(tab);
    await tab.close();
    const meanwhile = await tableAt('1');
    assert.deepEqual([meanwhile.x, meanwhile.y], [start.x, start.y]);
    await reopen();
    const after = await tableAt('1');
    assertNear(after, moved, 'both drags');
    assert.ok(
      Math.abs(after.x - firstOnly.x) > DRAG_STEP_CM / 2,
      `only the first drag: ${after.x}`,
    );
  });

  await step('a tab closed with the hall width unsent: it is saved on the next open', async () => {
    const tab = await freshTab();
    const before = (await floor()).plan.widthCm;
    await dropWrites(tab);
    await tab.keyboard.press('Escape');
    const field = tab.getByRole('textbox', { name: /Ширина/ }).first();
    await field.fill(String(before / 100 + 1));
    await field.press('Enter');
    await keptInBrowser(tab);
    await tab.close();
    assert.equal((await floor()).plan.widthCm, before);
    await reopen();
    assert.equal((await floor()).plan.widthCm, before + 100);
  });

  await step(
    'a session that ends with an edit unsent: the page stays and saves later',
    async () => {
      // The other tab would be sent to sign in by the same ended session.
      await page.goto('about:blank');
      const tab = await freshTab();
      const start = await tableAt('2');
      const cookies = await first.context.cookies();
      const sessionCookie = cookies.find((c) => c.name.endsWith('wp_session'));
      await first.context.clearCookies({ name: sessionCookie.name });
      await drag(
        tab,
        await screenPoint(tab, start.x, start.y),
        await screenPoint(tab, start.x, start.y + 100),
      );
      await tab.evaluate(() => globalThis.document.dispatchEvent(new Event('visibilitychange')));
      await tab.getByTestId('link-banner').getByText('Ви вийшли з облікового запису').waitFor();
      await tab.waitForTimeout(3000);
      assert.ok(new URL(tab.url()).pathname.endsWith('/seating'), tab.url());
      await first.context.addCookies([sessionCookie]);
      await tab.getByTestId('link-banner').waitFor({ state: 'detached', timeout: 30_000 });
      await saved(tab);
      assertNear(await tableAt('2'), { x: start.x, y: start.y + 100 }, 'the edit');
      await tab.close();
      // The browser's own report of the refusals this step caused.
      problems.splice(0, problems.length, ...problems.filter((text) => !text.includes('401')));
    },
  );

  await step('tablet: what can be done with a table is on screen', async () => {
    const tablet = await session(
      browser,
      { viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true },
      { register: false },
    );
    const medium = await tablet.context.newPage();
    watch(medium);
    await openPlan(medium, url);
    const table = await tableAt('1');
    const centre = await screenPoint(medium, table.x, table.y);
    await medium.touchscreen.tap(centre.x, centre.y);
    for (const name of ['Дублювати', 'Закріпити', 'Прибрати', 'Зняти вибір']) {
      const button = medium.getByTestId('context-bar').getByRole('button', { name, exact: true });
      const box = await button.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 768, `${name} is off screen: ${box.x}`);
      assert.ok(box.width >= 44 && box.height >= 44, `${name} is ${box.width}x${box.height}`);
    }
    await tablet.context.close();
  });

  await step('phone: tap a chair, choose a guest in the sheet', async () => {
    const phone = await session(
      browser,
      { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true },
      { register: false },
    );
    const small = await phone.context.newPage();
    watch(small);
    await openPlan(small, url);
    await small.getByRole('button', { name: 'Показати весь зал' }).tap();
    await small.waitForTimeout(300);
    const table = await tableAt('1');
    // Fitted, a chair is too small for a finger: tapping the table moves close to it.
    const centre = await screenPoint(small, table.x, table.y);
    await small.touchscreen.tap(centre.x, centre.y);
    await small.waitForTimeout(300);
    const chair = await screenPoint(small, table.x + CHAIR_RADIUS, table.y);
    await small.touchscreen.tap(chair.x, chair.y);
    await small.getByRole('dialog').waitFor();
    await shot(small, 'smoke-phone-sheet');
    const before = (await seatedNames()).length;
    await small
      .getByRole('dialog')
      .getByRole('button', { name: /^Посадити: / })
      .first()
      .tap();
    await saved(small);
    await small.waitForTimeout(400);
    assert.equal((await seatedNames()).length, before + 1);
    await phone.context.close();
  });

  await step('keyboard only: seat from the list of tables', async () => {
    await openPlan(page, url);
    await page.getByRole('button', { name: 'Столи списком' }).press('Enter');
    const free = page.getByRole('button', { name: 'Посадити: Стіл 3, місце 8' });
    await free.press('Enter');
    const before = (await seatedNames()).length;
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Посадити: / })
      .first()
      .press('Enter');
    await saved(page);
    await page.waitForTimeout(400);
    assert.equal((await seatedNames()).length, before + 1);
    // The dialog has moved on to the next free chair and keeps the keyboard.
    await page.getByRole('dialog', { name: 'Стіл 3, місце 9' }).waitFor();
    await page.locator('[role="dialog"] input:focus').waitFor();
    await shot(page, 'smoke-list');
    await page.keyboard.press('Escape');
    // Back on the chair the dialog had reached, not at the top of the page.
    await page.locator('[aria-label="Посадити: Стіл 3, місце 9"]:focus').waitFor();
  });

  assert.deepEqual(
    problems.filter((text) => !/net::ERR_(FAILED|INTERNET_DISCONNECTED)/.test(text)),
    [],
  );
  console.log('seating smoke passed');
} finally {
  await browser.close();
}

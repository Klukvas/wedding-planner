import { randomUUID } from 'node:crypto';
import { getBrand } from '@wp/config/brand';
import { LOCALE_COOKIE } from '@wp/core/http';
import { register, type Api } from './api.js';
import { BASE_URL, email, kyivDate } from './env.js';
import type { Client } from './test.js';
import { closeToasts } from './toast.js';
import { expect, type APIResponse, type Locator, type Page, type Route } from '@playwright/test';

export async function wedding({ context }: Client, withEvent = false) {
  const address = email('contacts');
  const api = await register(context, { email: address, name: 'Олена' });
  const { id } = await api('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: kyivDate(150),
    city: 'Львів',
    locales: ['uk', 'pl', 'en'],
    defaultLocale: 'uk',
    events: withEvent ? [{ kind: 'banquet', startTime: '17:00' }] : [],
  });
  const base = `/weddings/${id}`;
  return { id, address, api, base, contacts: `${base}/timeline/contacts`, app: `/app/w/${id}` };
}

export async function createShare(api: Api, base: string, draft: object) {
  const path = `${base}/timeline/shares`;
  const preview = await api('POST', `${path}/preview`, draft);
  const share = await api('POST', path, {
    ...draft,
    requestId: randomUUID(),
    fingerprint: preview.fingerprint,
  });
  return { preview, share };
}

export async function checkLatePreview(
  page: Page,
  dialog: Locator,
  review: Locator,
  create: Locator,
) {
  // Simulate a response already handed to the browser when the draft changes.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (input, init) => {
      if (!String(input).endsWith('/timeline/shares/preview')) return send(input, init);
      window.fetch = send;
      const response = await send(input, init);
      const data = await response.json();
      document.documentElement.dataset.held = 'yes';
      await new Promise<void>((resolve) =>
        window.addEventListener('release-preview', () => resolve(), { once: true }),
      );
      const late = Response.json(data);
      const read = late.json.bind(late);
      // Marks the moment the screen has the stale reply in hand: only after the screen has
      // read it can the check below prove the stale reply was ignored, not just still pending.
      late.json = async () => {
        document.documentElement.dataset.held = 'read';
        return read();
      };
      return late;
    };
  });
  const addresses = dialog.getByRole('checkbox', { name: 'Адреси з мапою' });
  await addresses.uncheck();
  const older = page.waitForResponse(
    (res) => res.url().endsWith('/timeline/shares/preview') && res.ok(),
  );
  await review.click();
  const first = await (await older).json();
  expect(first.view).not.toHaveProperty('addresses');
  expect(first.fingerprint).toEqual(expect.any(String));
  await expect(page.locator('html')).toHaveAttribute('data-held', 'yes');
  await addresses.check();
  const newer = page.waitForResponse(
    (res) => res.url().endsWith('/timeline/shares/preview') && res.ok(),
  );
  await review.click();
  const response = await newer;
  const draft = response.request().postDataJSON();
  const { fingerprint, view } = await response.json();
  expect(view.addresses).toContainEqual(expect.objectContaining({ address: 'Ринок, 5' }));
  expect(fingerprint).toEqual(expect.any(String));
  expect(fingerprint).not.toBe(first.fingerprint);
  const article = dialog.getByRole('article');
  await expect(article).toContainText('Ринок, 5');
  await page.evaluate(() => window.dispatchEvent(new Event('release-preview')));
  await expect(page.locator('html')).toHaveAttribute('data-held', 'read');
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await expect(article).toContainText('Ринок, 5');
  await expect(create).toBeEnabled();
  return async () => {
    const posted = page.waitForRequest(
      (req) => req.url().endsWith('/timeline/shares') && req.method() === 'POST',
    );
    await create.click();
    expect((await posted).postDataJSON()).toMatchObject({ ...draft, fingerprint });
  };
}

/** Hold the real server reply until the pending state has been checked. */
export async function checkPendingWrite(
  page: Page,
  path: string,
  method: 'POST' | 'PATCH',
  button: Locator,
  check: () => Promise<void>,
) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  const pattern = '**' + path;
  const pending: Promise<void>[] = [];
  const handle = async (route: Route) => {
    if (route.request().method() !== method) return route.continue();
    writes++;
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  };
  const hold = (route: Route) => {
    const done = handle(route);
    pending.push(done);
    return done;
  };
  await page.route(pattern, hold);
  try {
    await button.dblclick();
    await expect.poll(() => writes).toBeGreaterThan(0);
    await expect(button).toBeDisabled();
    await check();
  } finally {
    release();
    // Fulfilling the write can itself trigger a list read on this route.
    for (const done of pending) await done;
    await page.unroute(pattern, hold);
  }
  expect(writes).toBe(1);
}

/**
 * Lets the server handle the first matching request, then drops its reply as a lost connection
 * would. The route stays registered: with `times: 1` Playwright switches interception off while
 * the next request is in flight, which sometimes leaves that request paused for ever. Call
 * `page.unrouteAll({ behavior: 'wait' })` once the page is done with the route.
 */
export async function loseFirstReply(
  page: Page,
  url: string,
  onReply: (response: APIResponse) => Promise<void> = async () => {},
) {
  let lost: number | undefined;
  let taken = false;
  await page.route(url, async (route) => {
    if (taken) return route.fallback();
    taken = true;
    const response = await route.fetch();
    lost = response.status();
    await onReply(response);
    await route.abort('failed');
  });
  // An assertion inside the handler would leave the request hanging, so the test checks this.
  return () => lost;
}

export async function doubleCreate(page: Page, dialog: Locator, create: Locator) {
  await checkPendingWrite(page, '/timeline/shares', 'POST', create, async () => {
    await expect(dialog.getByRole('button', { name: 'Назад' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
  });
  await expect(dialog).toBeHidden();
}

export async function checkSignature(root: Locator, locale: 'uk' | 'pl' | 'en') {
  const prefix = { uk: 'Працює на', pl: 'Działa dzięki serwisowi', en: 'Powered by' };
  await expect(
    root.getByText(`${prefix[locale]} ${getBrand().name}`, { exact: true }),
  ).toBeVisible();
}

export async function checkTargets(root: Locator, minimum: number) {
  const targets = root.locator(
    'a[href]:visible, button:visible, select:visible, textarea:visible, input:not([type=checkbox]):visible, label:has(input[type=checkbox]):visible',
  );
  await expect
    .poll(() =>
      targets.evaluateAll((elements, minimum) => {
        if (elements.length < minimum)
          return [`Expected at least ${minimum} controls, found ${elements.length}`];
        return elements.flatMap((element) => {
          const { width, height } = element.getBoundingClientRect();
          return width < 44 || height < 44
            ? [{ target: element.getAttribute('aria-label') ?? element.textContent, width, height }]
            : [];
        });
      }, minimum),
    )
    .toEqual([]);
  expect(
    await root.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

export async function planRead(page: Page, path: string, status: number) {
  const request = await page.waitForRequest(
    (req) => req.method() === 'GET' && req.url().endsWith(path),
  );
  const response = await request.response();
  expect(response?.status()).toBe(status);
  expect(await response!.finished()).toBeNull();
}

export async function refocusPlan(page: Page, path: string, status: number) {
  const hidden = await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    return document.visibilityState;
  });
  expect(hidden).toBe('hidden');
  await page.clock.fastForward(31_000);
  const read = planRead(page, path, status);
  const visible = await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    return document.visibilityState;
  });
  expect(visible).toBe('visible');
  await read;
}

export async function checkShareRefusal(page: Page) {
  const revoke = page.getByRole('button', { name: 'Відкликати посилання: Team' });
  await revoke.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Team');
  await page.route('**/timeline/shares', (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'forbidden' } } }),
  );
  await refocusPlan(page, '/timeline/shares', 403);
  await expect(dialog).toBeHidden();
  await expect(revoke).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Відкрити: Team' })).toHaveCount(0);
}

export async function checkMobilePlan(couple: Client, guest: Client, app: string, path: string) {
  const { page, context } = couple;
  for (const [locale, schedule, add, link, preview] of [
    ['uk', 'Розклад', 'Додати контакт', 'Нове посилання', 'Переглянути'],
    ['pl', 'Harmonogram', 'Dodaj kontakt', 'Nowy link', 'Podgląd'],
    ['en', 'Schedule', 'Add contact', 'New link', 'Preview'],
  ] as const) {
    await context.addCookies([{ name: LOCALE_COOKIE, value: locale, url: BASE_URL }]);
    await page.goto(app + '/timeline?tab=contacts');
    const panel = page.getByRole('tabpanel');
    await expect(panel.locator('a[href^="tel:"]')).toHaveCount(1);
    const addContact = panel.getByRole('button', { name: add, exact: true });
    await expect(addContact).toBeEnabled();
    await checkTargets(page.getByRole('tablist').filter({ hasText: schedule }), 2);
    await checkTargets(panel, 4);
    await addContact.click();
    const dialog = page.getByRole('dialog');
    await checkTargets(dialog, 12);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('tab', { name: schedule, exact: true }).click();
    const shares = page.locator('section[aria-labelledby="timeline-shares"]:visible');
    await expect(shares.getByRole('link')).toBeVisible();
    await checkTargets(shares, 5);
    await shares.getByRole('button', { name: link, exact: true }).click();
    const pick = dialog.getByRole('checkbox', { name: /Ola/ });
    await expect(pick).toBeVisible();
    await checkTargets(dialog, 10);
    await pick.check();
    await dialog.getByRole('button', { name: preview, exact: true }).click();
    const article = dialog.getByRole('article');
    await expect(article).toHaveAttribute('lang', locale);
    await checkSignature(article, locale);
    await checkTargets(dialog, 11);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await guest.page.goto(path + '?lang=' + locale);
    const main = guest.page.getByRole('main');
    await expect(main).toHaveAttribute('lang', locale);
    await expect(main.locator('section[id]')).toHaveCount(3);
    await checkSignature(main, locale);
    await checkTargets(main, 9);
  }
}

export async function expectCopied(page: Page, button: Locator, expected?: string) {
  // Keep the clipboard local to this page across concurrent workers and browser engines.
  await page.evaluate(() => {
    let text = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          text = value;
        },
        readText: async () => text,
      },
    });
  });
  await button.click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  if (expected) expect(copied).toBe(expected);
  await closeToasts(page, 'Посилання скопійовано');
  return copied;
}

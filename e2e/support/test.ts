import { randomBytes } from 'node:crypto';
import { devices, expect, test as base } from '@playwright/test';
import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  Locator,
  Page,
} from '@playwright/test';
import { BASE_URL } from './env.js';

export { expect };

export interface Client {
  context: BrowserContext;
  page: Page;
}
type Open = (options?: BrowserContextOptions) => Promise<Client>;

const { defaultBrowserType: _ignored, ...iphone } = devices['iPhone 15'];

const COMMON: BrowserContextOptions = {
  baseURL: BASE_URL,
  locale: 'uk-UA',
  timezoneId: 'Europe/Kyiv',
};

/** Telegram's in-app browser on iOS: the system WebKit view under its own user agent. */
export const TELEGRAM_IOS_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram-iOS/11.0';

const address = () => `10.${[...randomBytes(3)].join('.')}`;

function opener(browser: Browser, device: BrowserContextOptions, opened: BrowserContext[]): Open {
  return async (options) => {
    const context = await browser.newContext({
      ...COMMON,
      ...device,
      // There is no reverse proxy here, so the test plays it: each client has its own address
      // and the per-address limits do not add up across the run.
      extraHTTPHeaders: { 'x-forwarded-for': address() },
      ...options,
    });
    opened.push(context);
    return { context, page: await context.newPage() };
  };
}

export const test = base.extend<{ newPhone: Open; newDesktop: Open }, { phoneBrowser: Browser }>({
  // WebKit comes from the Playwright container; without it the runner's Chromium stands in.
  phoneBrowser: [
    async ({ playwright, browser }, use) => {
      const endpoint = process.env.E2E_WEBKIT_WS;
      if (!endpoint) return use(browser);
      const webkit = await playwright.webkit.connect(endpoint);
      await use(webkit);
      await webkit.close();
    },
    { scope: 'worker' },
  ],
  newPhone: async ({ phoneBrowser }, use) => {
    const opened: BrowserContext[] = [];
    await use(opener(phoneBrowser, iphone, opened));
    for (const context of opened) await context.close();
  },
  newDesktop: async ({ browser }, use) => {
    const opened: BrowserContext[] = [];
    await use(opener(browser, { viewport: { width: 1440, height: 900 } }, opened));
    for (const context of opened) await context.close();
  },
});

/**
 * Picks a radio the way a finger does: the input itself is visually hidden, its label is the
 * control.
 */
export async function choose(radio: Locator) {
  await radio.locator('xpath=..').click();
  await expect(radio).toBeChecked();
}

/**
 * Ticks a checkbox whose own picture lies over it. Forcing the click also skips the wait for the
 * page to be ready, and until then its controls take nothing.
 */
export async function tick(checkbox: Locator) {
  await expect(checkbox).toBeEnabled();
  await checkbox.check({ force: true });
}

/**
 * HTML to PDF with one headless browser for the whole process. The browser is one that is
 * already installed, never downloaded; a crashed one is replaced on the next render. Documents
 * get no network at all: everything they show is inside the HTML.
 */
import { existsSync } from 'node:fs';
import { AppError } from '@wp/core/errors';
import { chromium, type Browser } from 'playwright';

const MAX_PAGES = 2;
export const RENDER_TIMEOUT_MS = 60_000;

const SYSTEM_BROWSERS = [
  '/opt/pw-browsers/chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
];

export function browserPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CHROMIUM_EXECUTABLE_PATH) return env.CHROMIUM_EXECUTABLE_PATH;
  const found = [chromium.executablePath(), ...SYSTEM_BROWSERS].find((path) => existsSync(path));
  if (!found) throw new AppError('not_configured', 'No Chromium found for PDF rendering');
  return found;
}

/**
 * Runs in the page: waits for the fonts, then shrinks text marked with data-fit="min [wrapAt]"
 * (points) until it fits its box. It stays on one line down to wrapAt, then may wrap; with
 * "wrap" it may wrap from the start.
 *
 * A list marked data-names="min" has one size for all its names: it goes down until the list
 * fits and no name sticks out of its column, which the list's own box does not show. Only a
 * word too long even then is broken.
 */
export const PREPARE = `(async () => {
  await document.fonts.ready;
  const failed = [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family);
  const fits = (el) =>
    el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
  let overflow = 0;
  for (const el of document.querySelectorAll('[data-fit]')) {
    const [min, wrapAt] = el.dataset.fit.split(' ').map(Number);
    const start = parseFloat(getComputedStyle(el).fontSize) * 0.75;
    let size = start;
    const shrink = (floor) => {
      while (!fits(el) && size > floor) {
        size = Math.max(floor, size - 0.5);
        el.style.fontSize = size + 'pt';
      }
    };
    const wrapping = el.dataset.fit.endsWith(' wrap');
    if (!wrapping) {
      el.style.whiteSpace = 'nowrap';
      shrink(wrapAt || min);
    }
    if (wrapping || !fits(el)) {
      el.style.whiteSpace = 'normal';
      size = start;
      el.style.fontSize = size + 'pt';
      shrink(min);
    }
    if (!fits(el)) {
      el.style.overflowWrap = 'anywhere';
      shrink(min);
      if (!fits(el)) overflow += 1;
    }
  }
  for (const list of document.querySelectorAll('[data-names]')) {
    const min = Number(list.dataset.names);
    const names = [...list.children];
    let size = parseFloat(getComputedStyle(list).fontSize) * 0.75;
    // Width only: a serif's tails reach below its line box, which is not text left out.
    const narrow = (name) => name.scrollWidth <= name.clientWidth;
    const all = () => fits(list) && names.every(narrow);
    while (!all() && size > min) {
      size = Math.max(min, size - 0.5);
      list.style.fontSize = size + 'pt';
    }
    for (const name of names) if (!narrow(name)) name.style.overflowWrap = 'anywhere';
    if (!all()) overflow += 1;
  }
  return { failed, overflow };
})()`;

export interface Rendered {
  pdf: Buffer;
  /** Texts that did not fit even at their smallest size. */
  overflow: number;
}

/** A counting semaphore whose waiters can give up. */
class Slots {
  private free = MAX_PAGES;
  private readonly waiting: (() => void)[] = [];

  async acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (this.free > 0) this.free -= 1;
    else {
      await new Promise<void>((resolve, reject) => {
        const turn = () => {
          signal.removeEventListener('abort', give);
          resolve();
        };
        const give = () => {
          this.waiting.splice(this.waiting.indexOf(turn), 1);
          reject(signal.reason as Error);
        };
        signal.addEventListener('abort', give, { once: true });
        this.waiting.push(turn);
      });
    }
    return () => {
      const next = this.waiting.shift();
      if (next) next();
      else this.free += 1;
    };
  }
}

export class PdfBrowser {
  private browser: Promise<Browser> | null = null;
  private readonly slots = new Slots();

  private launch(): Promise<Browser> {
    if (!this.browser) {
      const launching = chromium.launch({
        executablePath: browserPath(),
        args: ['--font-render-hinting=none', '--disable-dev-shm-usage'],
      });
      this.browser = launching;
      const forget = () => {
        if (this.browser === launching) this.browser = null;
      };
      launching.then((browser) => browser.on('disconnected', forget), forget);
    }
    return this.browser;
  }

  async render(html: string, signal?: AbortSignal): Promise<Rendered> {
    const limit = AbortSignal.timeout(RENDER_TIMEOUT_MS);
    const deadline = signal ? AbortSignal.any([signal, limit]) : limit;
    const release = await this.slots.acquire(deadline);
    try {
      return await this.print(html, deadline);
    } finally {
      release();
    }
  }

  private async print(html: string, signal: AbortSignal): Promise<Rendered> {
    const browser = await this.launch();
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    // Closing the context makes every pending call of this render fail.
    const stop = () => void context.close().catch(() => undefined);
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      // data: URLs are not requests, so the embedded fonts and pictures still load.
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      await page.emulateMedia({ media: 'print' });
      await page.setContent(html, { waitUntil: 'load' });
      const { failed, overflow } = (await page.evaluate(PREPARE)) as {
        failed: string[];
        overflow: number;
      };
      if (failed.length > 0) throw new Error(`Fonts did not load: ${failed.join(', ')}`);
      const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true });
      return { pdf, overflow };
    } finally {
      signal.removeEventListener('abort', stop);
      await context.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    await browser?.then((b) => b.close()).catch(() => undefined);
  }

  /** For tests of the crash recovery. */
  async instance(): Promise<Browser> {
    return this.launch();
  }
}

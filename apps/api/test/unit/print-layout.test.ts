/** What a person holds: the smallest sizes, one baseline per row and one run of page numbers. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { printTheme } from '@wp/core/print';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserPath, PdfBrowser, PREPARE } from '../../src/print/browser.js';
import { composeHtml, type PrintData, type PrintOptions } from '../../src/print/compose.js';
import { printStrings } from '../../src/print/strings.js';

const LONG: [string, string][] = [
  ['Олександра-Вікторія', 'Христорождественська-Заболотна'],
  ['Małgorzata-Katarzyna', 'Brzęczyszczykiewicz-Wiśniewska'],
  ['Святослав', 'Константинопольський'],
  ['Ян', 'Лис'],
];

const context = (locale: 'uk' | 'pl', template = 'olive') => ({
  locale,
  strings: printStrings(locale),
  theme: printTheme(template),
  couple: ['Олена', 'Тарас'] as [string, string],
  watermark: null,
});
const options: PrintOptions = { paper: 'a4', names: true, dietary: false, allergyNames: false };

/** `people` guests at one table, the names taken in turn. */
function data(people: number): PrintData {
  const guests = Array.from({ length: people }, (_, i) => ({
    id: `g${i}`,
    firstName: LONG[i % LONG.length]![0],
    lastName: LONG[i % LONG.length]![1],
    ageGroup: 'adult' as const,
    status: 'attending' as const,
    dishId: null,
    dietary: null,
  }));
  return {
    qr: '<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>',
    timeline: [],
    events: [
      {
        id: 'e',
        subtitle: 'Банкет',
        date: '2030-06-15',
        menu: [],
        guests,
        hall: {
          widthCm: 1000,
          heightCm: 800,
          elements: [
            {
              id: 't',
              type: 'round',
              x: 500,
              y: 400,
              w: 300,
              h: 300,
              rotation: 0,
              zIndex: 0,
              seatCount: people,
              tableLabel: '12',
            },
          ],
          seats: guests.map((g, i) => ({ guestId: g.id, elementId: 't', seatIndex: i })),
        },
      },
    ],
  };
}

/** Run in the page. An empty inline block sits on the baseline of the line it is put in. */
const ROWS = `[...document.querySelectorAll('.list-row')].map((row) => {
  const name = row.querySelector('.list-name');
  const baseline = (el) => {
    const probe = document.createElement('i');
    probe.style.display = 'inline-block';
    el.prepend(probe);
    const at = probe.getBoundingClientRect().bottom;
    probe.remove();
    return at;
  };
  return {
    pt: parseFloat(getComputedStyle(name).fontSize) * 0.75,
    off: Math.abs(baseline(name) - baseline(row.querySelector('.list-table'))),
    clipped: name.scrollWidth > name.clientWidth + 1 || name.scrollHeight > name.clientHeight + 1,
  };
})`;

function hasBrowser(): boolean {
  try {
    browserPath();
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasBrowser())('printed layout with long names', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: browserPath() });
    page = await browser.newPage();
    await page.emulateMedia({ media: 'print' });
  }, 60_000);
  afterAll(() => browser.close());

  const prepared = async (html: string) => {
    await page.setContent(html);
    return (await page.evaluate(PREPARE)) as { overflow: number };
  };

  it.each(['uk', 'pl'] as const)(
    'keeps the entrance list at 11 pt or more, on the baseline of the table (%s)',
    async (locale) => {
      const html = composeHtml('seating_list', data(40), options, context(locale))!;
      expect((await prepared(html)).overflow).toBe(0);
      const rows = (await page.evaluate(ROWS)) as { pt: number; off: number; clipped: boolean }[];
      expect(rows).toHaveLength(40);
      for (const row of rows) {
        expect(row.pt).toBeGreaterThanOrEqual(10.99);
        expect(row.off).toBeLessThan(1.5);
        expect(row.clipped).toBe(false);
      }
    },
    60_000,
  );

  it.each(
    ['olive', 'lemon', 'poster'].flatMap((template) =>
      [10, 14, 24].map((people) => [template, people] as const),
    ),
  )(
    'never sets a name on a %s table card under 8 pt (%i guests)',
    async (template, people) => {
      const html = composeHtml('table_cards', data(people), options, context('uk', template))!;
      expect((await prepared(html)).overflow).toBe(0);
      const lists =
        (await page.evaluate(`[...document.querySelectorAll('.card-names')].map((el) => ({
        pt: parseFloat(getComputedStyle(el).fontSize) * 0.75,
        names: el.children.length,
      }))`)) as { pt: number; names: number }[];
      expect(lists.reduce((sum, list) => sum + list.names, 0)).toBe(people);
      for (const list of lists) expect(list.pt).toBeGreaterThanOrEqual(7.99);
    },
    60_000,
  );

  const hasPdftotext = (() => {
    try {
      execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!hasPdftotext)(
    'numbers the pages of the package in one run',
    async () => {
      const renderer = new PdfBrowser();
      const directory = mkdtempSync(join(tmpdir(), 'print-'));
      try {
        const html = composeHtml('print_package', data(40), options, context('uk'))!;
        const file = join(directory, 'package.pdf');
        writeFileSync(file, (await renderer.render(html)).pdf);
        const pages = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' })
          .split('\f')
          .slice(0, -1);
        expect(pages.length).toBeGreaterThan(5);
        pages.forEach((text, i) => {
          const numbers = [...text.matchAll(/(\d+) \/ (\d+)/g)].map((m) => `${m[1]}/${m[2]}`);
          expect(numbers).toEqual([`${i + 1}/${pages.length}`]);
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
        await renderer.close();
      }
    },
    90_000,
  );
});

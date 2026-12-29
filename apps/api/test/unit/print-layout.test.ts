/** What a person holds: the smallest sizes, one baseline per row and one run of page numbers. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEMPLATE_KEYS } from '@wp/core/contracts/site';
import { printTheme } from '@wp/core/print';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { browserPath, PdfBrowser, PREPARE } from '../../src/print/browser.js';
import { composeHtml, type PrintData, type PrintOptions } from '../../src/print/compose.js';
import { watermarkSize } from '../../src/print/html.js';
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
          parts: [],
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

/** Surnames of exactly `length` letters, without a place to break. */
const ALPHABETS = {
  cyrillic: 'Щаширожденственськийжмуфюмовська',
  latin: 'Wmaszczykiewiczmwandzwiedzowskaw',
};
const word = (alphabet: string, length: number) =>
  Array.from({ length }, (_, i) =>
    i === 0 ? alphabet[0] : alphabet[1 + ((i - 1) % (alphabet.length - 1))],
  ).join('');

/** Tables of 1 to 60 seats; surnames run through 1 to 60 letters, first names too. */
function crowd(alphabet: string): PrintData {
  const base = data(1);
  const event = base.events[0]!;
  const hall = event.hall!;
  const guests: typeof event.guests = [];
  const elements: typeof hall.elements = [];
  const seats: typeof hall.seats = [];
  for (let size = 1; size <= 60; size += 1) {
    const id = `t${size}`;
    elements.push({ ...hall.elements[0]!, id, seatCount: size, tableLabel: String(size) });
    for (let seat = 0; seat < size; seat += 1) {
      const n = guests.length;
      const guestId = `g${n}`;
      guests.push({
        ...event.guests[0]!,
        id: guestId,
        firstName: word(alphabet, 1 + ((n * 7) % (n % 5 === 0 ? 60 : 12))),
        lastName: word(alphabet, 1 + (n % 60)),
      });
      seats.push({ guestId, elementId: id, seatIndex: seat });
    }
  }
  return { ...base, events: [{ ...event, guests, hall: { ...hall, elements, seats } }] };
}

/** Run in the page: what is wrong with the table cards, one line each. */
const CARD_FAULTS = `(() => {
  const faults = [];
  const inside = (a, b) =>
    a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
  const textRects = (node, from = 0, to = node.textContent.length) => {
    const range = document.createRange();
    range.setStart(node.firstChild, from);
    range.setEnd(node.firstChild, to);
    return [...range.getClientRects()].filter((r) => r.width > 0);
  };
  [...document.querySelectorAll('.card')].forEach((card, at) => {
    const say = (what) => faults.push('card ' + at + ': ' + what);
    const outer = card.getBoundingClientRect();
    const blocks = [...card.querySelectorAll(
      '.card-kicker, .card-number, .card-inner > svg, .card-names, .card-couple, .card-qr, .card-find',
    )].map((el) => [el.getAttribute('class'), el.getBoundingClientRect()]);
    blocks.forEach(([name, box], i) => {
      if (!inside(box, outer)) say(name + ' leaves the card');
      if (i && box.top < blocks[i - 1][1].bottom - 1) say(name + ' overlaps ' + blocks[i - 1][0]);
    });
    for (const el of card.querySelectorAll('.card-couple, .card-kicker')) {
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
        say(el.getAttribute('class') + ' is cut');
    }
    const list = card.querySelector('.card-names');
    const area = list.getBoundingClientRect();
    const rows = [...list.children];
    rows.forEach((row, i) => {
      const box = row.getBoundingClientRect();
      const text = row.textContent;
      if (!inside(box, area)) say('name box leaves the list: ' + text);
      if (!textRects(row).every((r) => r.left >= box.left - 1 && r.right <= box.right + 1))
        say('text leaves its column: ' + text);
      for (const m of text.matchAll(/[^ -]+/g)) {
        const lines = new Set(textRects(row, m.index, m.index + m[0].length).map((r) => Math.round(r.top)));
        if (m[0].length <= 30 && lines.size > 1) say('word broken: ' + m[0]);
      }
      const next = rows[i + 1]?.getBoundingClientRect();
      if (next && Math.abs(next.left - box.left) < 1 && next.top - box.bottom < 3)
        say('no gap after: ' + text);
    });
    if (parseFloat(getComputedStyle(list).fontSize) * 0.75 < 7.99) say('names under 8 pt');
    // The arch narrows towards the top: the inner line, in millimetres of the card.
    if (card.querySelector(':scope > svg path[d*="C"]')) {
      const mm = outer.width / 95;
      for (const el of [...rows, ...card.querySelectorAll('.card-kicker, .card-number, .card-couple')]) {
        const range = document.createRange();
        range.selectNodeContents(el);
        for (const r of range.getClientRects()) {
          const y = (r.top - outer.top) / mm + 0.8;
          const half = 38.9 * (y >= 46 ? 1 : Math.sqrt(Math.max(0, 1 - ((46 - y) / 38.4) ** 2)));
          const reach = Math.max(47.5 - (r.left - outer.left) / mm, (r.right - outer.left) / mm - 47.5);
          if (reach > half) say('crosses the arch: ' + el.textContent);
        }
      }
    }
  });
  return faults;
})()`;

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

  it.each(TEMPLATE_KEYS)(
    'keeps every name of every table of 1 to 60 inside its box (%s)',
    async (template) => {
      for (const alphabet of Object.values(ALPHABETS)) {
        const many = crowd(alphabet);
        const long = {
          ...context('uk', template),
          couple: ['Олександра', 'Святослав'] as [string, string],
        };
        const html = composeHtml('table_cards', many, options, long)!;
        expect((await prepared(html)).overflow).toBe(0);
        const faults = (await page.evaluate(CARD_FAULTS)) as string[];
        expect(faults.slice(0, 5)).toEqual([]);
        expect(await page.locator('.card-names > div').count()).toBe(1830);
      }
    },
    120_000,
  );

  it.each(TEMPLATE_KEYS)(
    'keeps a name of 1 to 60 letters on its place card (%s)',
    async (template) => {
      for (const alphabet of Object.values(ALPHABETS)) {
        const many = crowd(alphabet);
        many.events[0]!.guests.length = 120;
        many.events[0]!.hall!.seats.length = 120;
        const html = composeHtml('place_cards', many, options, context('uk', template))!;
        expect((await prepared(html)).overflow).toBe(0);
        const out =
          await page.evaluate(`[...document.querySelectorAll('.place-name')].filter((box) => {
          const area = box.getBoundingClientRect();
          return [...box.children].some((line) => {
            const range = document.createRange();
            range.selectNodeContents(line);
            return [...range.getClientRects()].some((r) =>
              r.left < area.left - 2 || r.right > area.right + 2);
          }) || box.scrollHeight > box.clientHeight + 1;
        }).map((box) => box.textContent)`);
        expect(out).toEqual([]);
      }
    },
    120_000,
  );

  it.each(TEMPLATE_KEYS)(
    'keeps a couple of two 60-letter names inside the card (%s)',
    async (template) => {
      const couple = Object.values(ALPHABETS).map((a) => word(a, 60)) as [string, string];
      const html = composeHtml('table_cards', data(24), options, {
        ...context('uk', template),
        couple,
      })!;
      expect((await prepared(html)).overflow).toBe(0);
      expect(await page.evaluate(CARD_FAULTS)).toEqual([]);
    },
    60_000,
  );

  it('says which part of a table a card holds', async () => {
    const html = composeHtml('table_cards', data(60), options, context('uk'))!;
    await prepared(html);
    const kickers = await page.locator('.card-kicker').allTextContents();
    expect(kickers.length).toBeGreaterThan(1);
    expect(kickers).toEqual(kickers.map((_, i) => `Стіл · ${i + 1}/${kickers.length}`));
  }, 60_000);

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

describe('the watermark', () => {
  it('keeps the width of the old mark for long names and grows for short ones', () => {
    expect(watermarkSize('Wedding Planner')).toBe(56);
    expect(watermarkSize('Mirtelia')).toBe(84);
    expect(watermarkSize('M')).toBe(84);
    expect(watermarkSize('A'.repeat(20))).toBe(42);
    expect(watermarkSize('A'.repeat(60))).toBe(24);
  });
});

import { printTheme, tableLabelProblems } from '@wp/core/print';
import { afterAll, describe, expect, it } from 'vitest';
import { browserPath, PdfBrowser } from '../../api/src/print/browser.js';
import {
  composeHtml,
  eventSummary,
  kitchenCsv,
  type PrintData,
  type PrintOptions,
} from '../../api/src/print/compose.js';
import { printStrings } from '../../api/src/print/strings.js';
import { pdfFacts, strokedBoxes } from '../../api/test/integration/pdf-reader.js';
import { buildHall, HALL } from '../../../scripts/synthetic/hall.js';

const context = {
  locale: 'uk' as const,
  strings: printStrings('uk'),
  theme: printTheme('olive'),
  couple: ['Олена', 'Тарас'] as [string, string],
  watermark: null,
};
const options: PrintOptions = { paper: 'a3', names: true, dietary: true, allergyNames: true };

/** The demo hall with table 2 renumbered to "1" and table 3 left without a number. */
function hallData(title = 'Банкет', dish = 'Судак'): PrintData {
  const elements = buildHall('t').map((e) => ({
    ...e,
    rotation: 0,
    zIndex: 0,
    tableLabel: e.tableLabel === '2' ? '1' : e.tableLabel === '3' ? null : e.tableLabel,
  }));
  const tables = buildHall('t').filter((e) => ['1', '2', '3'].includes(e.tableLabel ?? ''));
  const names = ['Ганна', 'Богдан', 'Віра'];
  return {
    qr: null,
    timeline: [],
    events: [
      {
        id: 'e',
        subtitle: title,
        date: '2030-06-15',
        menu: [{ id: 'd', label: dish, isChildMenu: false }],
        hall: {
          ...HALL,
          parts: [],
          elements,
          seats: tables.map((t, i) => ({ guestId: `g${i}`, elementId: t.id, seatIndex: 0 })),
        },
        guests: tables.map((_, i) => ({
          id: `g${i}`,
          firstName: names[i]!,
          lastName: 'Коваль',
          ageGroup: 'adult' as const,
          status: 'attending' as const,
          dishId: 'd',
          dietary: i === 2 ? 'горіхи' : null,
        })),
      },
    ],
  };
}

const html = (kind: 'place_cards' | 'kitchen_summary' | 'floor_plan', data = hallData()) =>
  composeHtml(kind, data, options, context)!;

describe('tables with a repeated or missing number', () => {
  it('stay apart in the kitchen summary', () => {
    const { tables } = eventSummary(hallData().events[0]!, options);
    expect(tables.map((t) => [t.table, t.guests])).toEqual([
      ['1', 1],
      ['1', 1],
      [null, 1],
    ]);
    expect(tables.every((t) => t.tableId !== null)).toBe(true);
  });

  it('are not called "no table" where allergies are listed', () => {
    expect(html('kitchen_summary')).toContain('Стіл без номера');
    expect(html('kitchen_summary')).not.toContain(context.strings.noTable);
    const csv = kitchenCsv(hallData(), options, context)!;
    expect(csv).toContain('Стіл без номера');
    expect(csv).not.toContain(context.strings.noTable);
  });

  it('still give every seated guest a place card', () => {
    const cards = html('place_cards');
    expect(cards).toContain('Віра Коваль');
    expect(cards).not.toContain('Стіл null');
  });

  it('are named in the plan legend', () => {
    expect(html('floor_plan')).toContain('Стіл без номера');
  });

  it('are reported before anything is exported', () => {
    const { elements } = hallData().events[0]!.hall!;
    expect(tableLabelProblems(elements)).toEqual({ duplicates: ['1'], unlabelled: 1 });
    expect(tableLabelProblems(buildHall('t'))).toEqual({ duplicates: [], unlabelled: 0 });
  });
});

/** A full table, one where nobody has answered yet, and a guest without a seat. */
function mixedAnswers(): PrintData {
  const data = hallData();
  const event = data.events[0]!;
  const [first] = event.guests;
  const extra = (id: string, status: 'attending' | 'pending') => ({
    ...first!,
    id,
    status,
    dishId: status === 'pending' ? null : 'd',
    dietary: null,
  });
  event.guests.push(extra('p1', 'pending'), extra('p2', 'pending'), extra('loose', 'attending'));
  const quiet = event.hall!.elements.find((e) => e.tableLabel === '4')!;
  const busy = event.hall!.seats[0]!.elementId;
  event.hall!.seats.push(
    { guestId: 'p1', elementId: quiet.id, seatIndex: 0 },
    { guestId: 'p2', elementId: busy, seatIndex: 1 },
  );
  return data;
}

describe('kitchen totals against the seated count', () => {
  const seatedCount = mixedAnswers().events[0]!.hall!.seats.length;

  it('lists every table with guests, those who have not answered in their own column', () => {
    const document = html('kitchen_summary', mixedAnswers());
    const table = document.slice(document.indexOf(context.strings.byTable));
    const cells = (row: string) =>
      [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''));
    const rows = table
      .split(/<tr[^>]*>/)
      .map(cells)
      .filter((r) => r.length > 0);
    expect(table).toContain(context.strings.pending);
    // Last three columns: confirmed, not yet answered, total.
    const tail = rows.map((r) => [r[0], ...r.slice(-3).map((c) => (c === '·' ? 0 : Number(c)))]);
    expect(tail).toContainEqual([`${context.strings.table} 4`, 0, 1, 1]);
    expect(tail).toContainEqual([`${context.strings.table} 1`, 1, 1, 2]);
    expect(tail.at(-1)).toEqual([context.strings.total, 4, 2, 6]);
    const seated = tail.slice(0, -1).filter(([name]) => name !== context.strings.noTable);
    expect(seated.reduce((sum, r) => sum + (r[3] as number), 0)).toBe(seatedCount);
  });

  it('gives the CSV the same column, per table and in total', () => {
    const csv = kitchenCsv(mixedAnswers(), { ...options, dietary: false }, context)!;
    const [header, ...rows] = csv
      .replace('\uFEFF', '')
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(','));
    expect(header!.at(-1)).toBe(context.strings.csv.pending);
    const people = rows.filter((r) => r[2] === context.strings.csv.guests);
    const total = people.find((r) => r[1] === context.strings.total)!;
    expect(total.slice(-2)).toEqual(['4', '2']);
    const perTable = people.filter((r) => r !== total);
    expect(perTable.reduce((sum, r) => sum + Number(r.at(-2)) + Number(r.at(-1)), 0)).toBe(6);
    expect(perTable.find((r) => r[1] === '4')!.slice(-2)).toEqual(['0', '1']);
  });
});

/** Three events with a short plan each. */
const day = (): PrintData => ({
  qr: null,
  events: [],
  timeline: ['Церемонія', 'Банкет', 'Вечірка'].map((subtitle) => ({
    subtitle,
    zone: 'GMT+3',
    items: ['10:00', '11:00', '12:00'].map((startTime) => ({
      startTime,
      dayOffset: 0,
      durationMin: 30,
      title: 'Пункт',
      description: null,
      responsible: 'Ірина',
      location: null,
    })),
  })),
});

function chromium(): boolean {
  try {
    browserPath();
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!chromium())('scale of the plan in the package', () => {
  const browser = new PdfBrowser();
  afterAll(() => browser.close());

  it('does not give each event of the day plan a page of its own', async () => {
    const { pdf } = await browser.render(composeHtml('timeline', day(), options, context)!);
    expect(pdfFacts(pdf).pages).toHaveLength(1);
  }, 60_000);

  it.each([
    ['event title', 'Б'.repeat(80), 'Судак'],
    ['dish', 'Банкет', 'ю'.repeat(120)],
  ])(
    'is not changed by an unbreakable %s',
    async (_what, title, dish) => {
      const document = composeHtml('print_package', hallData(title, dish), options, context)!;
      const { pdf } = await browser.render(document);
      // 30 × 22 m at 1:100.
      const walls = strokedBoxes(pdf).filter(
        (b) => Math.abs(b.widthMm - 300) < 0.5 && Math.abs(b.heightMm - 220) < 0.5,
      );
      expect(walls).toHaveLength(1);
    },
    60_000,
  );
});

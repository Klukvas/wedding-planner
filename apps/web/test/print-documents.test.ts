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
import { strokedBoxes } from '../../api/test/integration/pdf-reader.js';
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

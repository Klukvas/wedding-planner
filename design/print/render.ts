/**
 * Renders every printed document for the synthetic wedding, to look at them:
 * `pnpm build:packages && pnpm exec tsx design/print/render.ts <out-dir> [template] [locale]`,
 * then e.g. `pdftoppm -r 70 -png <out-dir>/table_cards.pdf <out-dir>/table-cards`.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import { printTheme } from '@wp/core/print';
import { PdfBrowser } from '../../apps/api/src/print/browser.js';
import { composeHtml, kitchenCsv, type PrintData } from '../../apps/api/src/print/compose.js';
import { formatDate } from '../../apps/api/src/print/html.js';
import { qrSvg } from '../../apps/api/src/print/qr.js';
import { printStrings } from '../../apps/api/src/print/strings.js';
import { buildHouseholds } from '../../scripts/synthetic/guests.js';
import { buildHall, HALL, seatGuests } from '../../scripts/synthetic/hall.js';
import { createRandom } from '../../scripts/synthetic/random.js';

const LONG = [
  ['Олександра-Вікторія', 'Христофорова-Задніпрянська'],
  ['Maksymilian', 'Brzęczyszczykiewicz-Wiśniewski'],
  ['Владислава', 'Крижанівська-Голубовська'],
  ['Małgorzata Aleksandra', 'Świętochowska'],
  ['Єлизавета', 'Ґудзь'],
];

const MENU = [
  { id: 'meat', label: 'Телятина з печеними овочами', isChildMenu: false },
  { id: 'fish', label: 'Судак з вершковим соусом', isChildMenu: false },
  { id: 'veg', label: 'Різото з білими грибами', isChildMenu: false },
  { id: 'kids', label: 'Дитяче меню: курячі нагетси', isChildMenu: true },
];

const NOTES = ['Алергія на горіхи', 'Без лактози', 'Целіакія', 'Алергія на морепродукти'];

function sampleData(locale: Locale = 'uk'): PrintData {
  const households = buildHouseholds(createRandom(7), 'preview', 150);
  const elements = buildHall('preview');
  const guests = households.flatMap((h) => h.guests);
  LONG.forEach(([firstName, lastName], i) => {
    Object.assign(guests[i * 13]!, { firstName, lastName, reply: 'attending' });
  });
  const seats = seatGuests(households, elements, guests.filter((g) => g.reply !== 'declined').length - 4);
  const strings = printStrings(locale);
  const subtitle = `${strings.eventKinds.banquet} · ${formatDate('2030-06-15', locale)}`;
  const random = createRandom(11);
  return {
    qr: null,
    events: [
      {
        id: 'banquet',
        subtitle,
        date: '2030-06-15',
        menu: MENU,
        hall: {
          ...HALL,
          elements: elements.map((e) => ({ ...e, rotation: 0, zIndex: 0 })),
          seats,
        },
        guests: guests.map((g, i) => ({
          id: g.id,
          firstName: g.firstName,
          lastName: g.lastName,
          ageGroup: g.ageGroup,
          status: g.reply,
          dishId:
            g.reply !== 'attending'
              ? null
              : g.ageGroup === 'adult'
                ? MENU[random.int(0, 2)]!.id
                : 'kids',
          dietary: i % 17 === 3 ? NOTES[i % NOTES.length]! : null,
        })),
      },
    ],
    timeline: [
      {
        subtitle,
        zone: 'GMT+3',
        timezone: 'Europe/Kyiv',
        items: [
          ['10:00', 0, 120, 'Збори нареченої', 'Макіяж, зачіска, фото деталей', 'Леся, стиліст', 'Готель «Опера»'],
          ['13:30', 0, 30, 'Перша зустріч і фотосесія пари', null, 'Фотограф Андрій', 'Парк біля ратуші'],
          ['15:00', 0, 45, 'Церемонія', 'Виносить каблучки Марко. Після церемонії вітання та фото з усіма гостями.', 'Ведуча Ірина', 'Сад садиби'],
          ['16:30', 0, 60, 'Фуршет', null, 'Кухня', 'Тераса'],
          ['17:30', 0, 180, 'Банкет', 'Перша гаряча страва о 18:00', 'Кухня, ведуча', 'Велика зала'],
          ['20:30', 0, 15, 'Перший танець', null, 'Музиканти', null],
          ['23:00', 0, 30, 'Весільний торт', null, 'Площадка', 'Тераса'],
          ['00:30', 1, null, 'Проводжаємо молодят', 'Бенгальські вогні біля входу', null, null],
        ].map(([startTime, dayOffset, durationMin, title, description, responsible, location]) => ({
          startTime: startTime as string,
          dayOffset: dayOffset as number,
          durationMin: durationMin as number | null,
          title: title as string,
          description: description as string | null,
          responsible: responsible as string | null,
          location: location as string | null,
        })),
      },
    ],
  };
}

const [out = 'var/print-preview', template = 'olive', locale = 'uk'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const theme = printTheme(template);
const context = {
  locale: locale as Locale,
  strings: printStrings(locale as Locale),
  theme,
  couple: ['Олена', 'Тарас'] as [string, string],
  watermark: process.env.PREVIEW_WATERMARK ? getBrand().name : null,
};
const data = sampleData(locale as Locale);
data.qr = await qrSvg('https://example.test/find/AbCdEf0123456789', theme.ink);
const options = { paper: 'a3' as const, names: true, dietary: true, allergyNames: false };
const browser = new PdfBrowser();
const kinds = [
  'floor_plan',
  'seating_list',
  'table_cards',
  'place_cards',
  'kitchen_summary',
  'timeline',
  'print_package',
] as const;
for (const kind of kinds) {
  const started = performance.now();
  const html = composeHtml(kind, data, options, context)!;
  const { pdf, overflow } = await browser.render(html);
  await writeFile(join(out, `${kind}.pdf`), pdf);
  console.log(kind, `${Math.round(performance.now() - started)} ms`, `${pdf.length} B`, overflow);
}
await writeFile(join(out, 'kitchen.csv'), kitchenCsv(data, options, context)!);
await browser.close();

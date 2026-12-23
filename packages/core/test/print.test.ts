import { describe, expect, it } from 'vitest';
import { FONT_PAIRS } from '@wp/config/fonts';
import { contrastRatio } from '../src/brand/color.js';
import { TEMPLATE_KEYS } from '../src/contracts/site.js';
import {
  compareTables,
  entranceList,
  kitchenSummary,
  fitTableLabel,
  printTextWidth,
  paginateList,
  paperMm,
  planLayout,
  printTheme,
  type KitchenGuest,
  type ListRow,
} from '../src/print/index.js';

const hall = (width: number, height: number) => ({ x: 0, y: 0, width, height });

describe('plan layout', () => {
  it('takes the largest scale that fits the sheet', () => {
    expect(planLayout(hall(800, 600), 'a3')).toMatchObject({ scale: 50, orientation: 'landscape' });
    expect(planLayout(hall(2000, 1500), 'a3').scale).toBe(100);
    expect(planLayout(hall(3000, 2200), 'a3').scale).toBe(100);
    expect(planLayout(hall(3000, 2200), 'a4').scale).toBe(200);
    expect(planLayout(hall(1500, 3000), 'a3')).toMatchObject({ orientation: 'portrait' });
  });

  it('never exceeds the printable area', () => {
    for (const [w, h] of [
      [300, 300],
      [1234, 987],
      [2500, 900],
      [3000, 2200],
      [5000, 3300],
    ]) {
      for (const paper of ['a4', 'a3'] as const) {
        const layout = planLayout(hall(w!, h!), paper);
        for (const tile of layout.tiles) {
          expect(paperMm(tile.view.width, layout.scale)).toBeLessThanOrEqual(layout.area.width);
          expect(paperMm(tile.view.height, layout.scale)).toBeLessThanOrEqual(layout.area.height);
        }
      }
    }
  });

  it('tiles a hall too large even at 1:200, with overlap and full coverage', () => {
    const layout = planLayout(hall(12_000, 8000), 'a4');
    expect(layout.scale).toBe(200);
    expect(layout.tiles).toHaveLength(layout.columns * layout.rows);
    expect(layout.tiles.length).toBeGreaterThan(1);
    const [first, second] = layout.tiles;
    // 10 mm of overlap at 1:200 is two metres of hall.
    expect(first!.view.x + first!.view.width - second!.view.x).toBeCloseTo(200);
    const last = layout.tiles.at(-1)!.view;
    expect(last.x + last.width).toBeGreaterThanOrEqual(12_000);
    expect(last.y + last.height).toBeGreaterThanOrEqual(8000);
  });
});

describe('print theme', () => {
  it('reads on white for every template, dark ones included', () => {
    for (const key of TEMPLATE_KEYS) {
      const theme = printTheme(key);
      for (const color of [theme.ink, theme.muted, theme.accent]) {
        expect(contrastRatio(color, '#ffffff'), `${key} ${color}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(printTheme('evening').ink).toBe('#1d2731');
  });

  it('follows the colours and fonts the couple chose', () => {
    const theme = printTheme('olive', { accent: '#8c4a2f', fontPair: 9, ink: '#eeeeee' });
    expect(theme.accent).toBe('#8c4a2f');
    expect(theme.display).toBe(FONT_PAIRS.find((p) => p.id === 9)!.display);
    expect(contrastRatio(theme.ink, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(printTheme('unknown').template).toBe('olive');
  });
});

describe('entrance list', () => {
  const guest = (lastName: string, firstName = 'А') => ({ firstName, lastName, table: '1' });
  const names = (rows: ListRow[]) => rows.flatMap((r) => (r.kind === 'guest' ? [r.name] : []));
  const letters = (rows: ListRow[]) => rows.flatMap((r) => (r.kind === 'letter' ? [r.letter] : []));

  it('orders by the alphabet of the language', () => {
    const uk = entranceList(
      ['Яременко', 'Євтушенко', 'Іваненко', 'Жук', 'Гайда', 'Ґудзь'].map((n) => guest(n)),
      'uk',
    );
    expect(letters(uk)).toEqual(['Г', 'Ґ', 'Є', 'Ж', 'І', 'Я']);
    const pl = entranceList(
      ['Zając', 'Łukasik', 'Lis', 'Żak', 'Źródło', 'Mazur'].map((n) => guest(n)),
      'pl',
    );
    expect(letters(pl)).toEqual(['L', 'Ł', 'M', 'Z', 'Ź', 'Ż']);
  });

  it('puts the surname first and a guest without one under the first name', () => {
    const rows = entranceList(
      [guest('Мельник', 'Яна'), guest('Мельник', 'Андрій'), guest('', 'Боря')],
      'uk',
    );
    expect(names(rows)).toEqual(['Боря', 'Мельник Андрій', 'Мельник Яна']);
    expect(letters(rows)).toEqual(['Б', 'М']);
  });

  it('paginates without orphan letters and repeats the letter', () => {
    const rows = entranceList(
      Array.from({ length: 25 }, (_, i) => guest(i < 7 ? 'Ааа' : 'Ббб', `${i}`)),
      'uk',
    );
    const pages = paginateList(rows, 9);
    const columns = pages.flat();
    expect(columns.every((c) => c.length <= 9 && c.at(-1)!.kind === 'guest')).toBe(true);
    expect(columns.slice(1).every((c) => c[0]!.kind === 'letter')).toBe(true);
    expect(names(columns.flat())).toEqual(names(rows));
    expect(pages.every((p) => p.length <= 2)).toBe(true);
  });

  it('counts a taller row as what it takes of the column', () => {
    const rows = entranceList(
      ['Аа', 'Аб', 'Ав', 'Аг', 'Бб'].map((lastName) => ({ firstName: '', lastName, table: '1' })),
      'uk',
    );
    const tall = (row: (typeof rows)[number]) =>
      row.kind === 'guest' && row.name === 'Аб' ? 1.5 : 1;
    const columns = paginateList(rows, 4, 2, tall).flat();
    for (const column of columns) {
      expect(column.reduce((sum, row) => sum + tall(row), 0)).toBeLessThanOrEqual(4);
      expect(column.at(-1)?.kind).toBe('guest');
    }
    expect(columns.flat().filter((row) => row.kind === 'guest')).toHaveLength(5);
  });

  it('orders tables as numbers', () => {
    expect(['10', 'A', '2', '1'].sort(compareTables)).toEqual(['1', '2', '10', 'A']);
  });
});

describe('kitchen summary', () => {
  const guest = (patch: Partial<KitchenGuest>): KitchenGuest => ({
    name: 'Гість',
    ageGroup: 'adult',
    status: 'attending',
    dishId: 'meat',
    table: '2',
    seat: 1,
    dietary: null,
    ...patch,
  });
  const menu = [
    { id: 'meat', label: 'М’ясо', isChildMenu: false },
    { id: 'kids', label: 'Дитяче', isChildMenu: true },
  ];
  const guests = [
    guest({ dietary: 'Горіхи' }),
    guest({ name: 'Друг', seat: 2, dietary: ' горіхи ' }),
    guest({ ageGroup: 'child', dishId: 'kids', table: '10' }),
    guest({ status: 'pending', dishId: null, table: null }),
    guest({ status: 'declined', dietary: 'лактоза' }),
  ];

  it('counts dishes per type and table without names', () => {
    const summary = kitchenSummary(guests, menu, { withNames: false });
    expect(summary).toMatchObject({ attending: 3, pending: 1, childMenus: 1, allergies: 2 });
    expect(summary.dishes.map((d) => d.count)).toEqual([2, 1]);
    expect(summary.tables.map((t) => t.table)).toEqual(['2', '10', null]);
    expect(summary.tables[0]!.allergies).toEqual([{ text: 'Горіхи', count: 2, people: [] }]);
    expect(summary.tables[1]).toMatchObject({ children: 1, dishes: { kids: 1 } });
    expect(JSON.stringify(summary)).not.toContain('Друг');
  });

  it('counts, table by table, those who have not answered', () => {
    const summary = kitchenSummary(
      [...guests, guest({ status: 'pending', table: '12' }), guest({ status: 'pending' })],
      menu,
      { withNames: false },
    );
    expect(summary.tables.map((t) => [t.table, t.guests, t.pending])).toEqual([
      ['2', 2, 1],
      ['10', 1, 0],
      ['12', 0, 1],
      [null, 0, 1],
    ]);
    const seated = summary.tables.reduce((sum, t) => sum + t.guests + t.pending, 0);
    expect(seated).toBe(summary.attending + summary.pending);
  });

  it('names people only when asked', () => {
    const summary = kitchenSummary(guests, menu, { withNames: true });
    expect(summary.tables[0]!.allergies[0]!.people).toEqual([
      { name: 'Гість', seat: 1 },
      { name: 'Друг', seat: 2 },
    ]);
  });
});

describe('table label inside its table', () => {
  const fit = (text: string, width: number, height: number) =>
    fitTableLabel(text, { width, height }, { max: 56, min: 21 });
  const inside = (text: string, width: number, height: number) => {
    const { lines, fontSize } = fit(text, width, height);
    for (const line of lines) expect(printTextWidth(line, fontSize)).toBeLessThanOrEqual(width);
    expect(lines.length * fontSize).toBeLessThanOrEqual(height);
    return { lines, fontSize };
  };

  it('keeps a number as large as the table allows', () => {
    expect(fit('7', 180, 180)).toEqual({ lines: ['7'], fontSize: 56 });
  });

  it('shrinks and then breaks a long label instead of letting it over the chairs', () => {
    expect(inside('Друзі 12', 150, 150).lines).toEqual(['Друзі 12']);
    expect(inside('Молоді 1', 90, 90).lines).toEqual(['Молоді', '1']);
    inside('WWWWWWWW', 150, 150);
  });

  it('shortens what cannot be read at any size in the room there is', () => {
    const { lines, fontSize } = inside('Родичі12', 60, 40);
    expect(fontSize).toBeGreaterThanOrEqual(21);
    expect(lines.join('')).toMatch(/…$/);
  });
});

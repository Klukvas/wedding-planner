import { describe, expect, it } from 'vitest';
import { suggestForCity } from '../src/guests/cities.js';
import { decodeText, detectDelimiter } from '../src/guests/decode.js';
import { findDuplicates, withoutExisting } from '../src/guests/duplicates.js';
import { csvLine } from '../src/guests/export.js';
import { guessShape, mapRows } from '../src/guests/import-table.js';
import { parseGuestText } from '../src/guests/import-text.js';
import { parseAgeGroup, parsePhone } from '../src/guests/import-values.js';

const limits = { maxHouseholdSize: 30, maxTags: 20 };
const text = (value: string) => parseGuestText(value, 'UA', limits);
const names = (parsed: ReturnType<typeof text>) =>
  parsed.households.map((h) => h.guests.map((g) => `${g.firstName} ${g.lastName}`.trim()));

describe('a companion written before the number', () => {
  it.each([
    ['UA', 'Іван Коваль +1 067 123 45 67', 1, '+380671234567'],
    ['UA', 'Іван Коваль, +2 (067) 123-45-67', 2, '+380671234567'],
    ['PL', 'Jan Kowalski +1 501 234 567', 1, '+48501234567'],
    ['UA', 'John Smith +1 202 555 0100', 0, '+12025550100'],
    ['UA', 'Іван Коваль +380 67 123 45 67', 0, '+380671234567'],
    ['UA', 'Іван Коваль +3 8 067 123 45 67', 0, '+380671234567'],
  ] as const)('%s: %s', (country, line, plusOnes, phone) => {
    const [household] = parseGuestText(line, country, limits).households;
    expect([household!.plusOnes, household!.phoneE164]).toEqual([plusOnes, phone]);
    expect(household!.guests).toHaveLength(1);
  });
});

describe('pasted list', () => {
  it('reads a family per line with companions and children', () => {
    const parsed = text(
      [
        '1. Іван Петренко, Марія Петренко, Софійка (дитина)',
        '',
        '- Jan Kowalski +1',
        'Петренки: Остап, Соломія (5 років), Назар*',
        'Kasia Nowak (nastolatka) & Zosia (2 lata); plus 2',
        'Олег Мельник, +1, 067 123-45-67, oleg@example.test',
      ].join('\n'),
    );
    expect(parsed.issues).toEqual([]);
    expect(names(parsed)).toEqual([
      ['Іван Петренко', 'Марія Петренко', 'Софійка'],
      ['Jan Kowalski'],
      ['Остап', 'Соломія', 'Назар'],
      ['Kasia Nowak', 'Zosia'],
      ['Олег Мельник'],
    ]);
    const [family, jan, named, teens, oleg] = parsed.households;
    expect(family!.guests[2]!.ageGroup).toBe('child');
    expect(jan!.plusOnes).toBe(1);
    expect(named!.name).toBe('Петренки');
    expect(named!.guests.map((g) => g.ageGroup)).toEqual(['adult', 'child', 'child']);
    expect(teens!.guests.map((g) => g.ageGroup)).toEqual(['teen', 'infant']);
    expect(teens!.plusOnes).toBe(2);
    expect(oleg).toMatchObject({
      plusOnes: 1,
      phoneE164: '+380671234567',
      email: 'oleg@example.test',
    });
  });

  it('reports lines without a name and keeps the rest', () => {
    const parsed = text('Іван\n+1\nМарія');
    expect(parsed.issues).toEqual([{ row: 2, code: 'missing_name', fatal: true }]);
    expect(names(parsed)).toEqual([['Іван'], ['Марія']]);
  });

  it('refuses a household above the size limit', () => {
    const parsed = parseGuestText('а, б, в', 'UA', { ...limits, maxHouseholdSize: 2 });
    expect(parsed.issues[0]!.code).toBe('household_too_large');
    expect(parsed.households).toEqual([]);
  });
});

describe('table', () => {
  const read = (rows: string[][]) => mapRows(rows, guessShape(rows), 'UA', limits);

  it('recognises headers in three languages', () => {
    for (const header of [
      ['Сім’я', 'Ім’я', 'Прізвище', 'Вік', 'Телефон'],
      ['Rodzina', 'Imię', 'Nazwisko', 'Wiek', 'Telefon'],
      ['Household', 'First name', 'Last name', 'Age', 'Phone'],
    ]) {
      expect(guessShape([header]).mapping).toEqual({
        household: 0,
        firstName: 1,
        lastName: 2,
        ageGroup: 3,
        phone: 4,
      });
    }
  });

  it('groups members, keeps namesake families apart and reports bad values per row', () => {
    const parsed = read([
      ['Сім’я', 'Ім’я', 'Вік', 'Телефон', 'Теги', 'Сторона'],
      ['Мельники', 'Олег', '', '+380671111111', 'a, b, a', 'наречена'],
      ['Мельники', 'Ірина', 'дитина', '', '', ''],
      ['Мельники', 'Петро', '', '+380672222222', '', ''],
      ['Мельники', 'Галина', 'хтозна', '123', '', ''],
      ['Інші', '', '', '', '', ''],
    ]);
    expect(parsed.households.map((h) => h.guests.map((g) => g.firstName))).toEqual([
      ['Олег', 'Ірина'],
      ['Петро', 'Галина'],
    ]);
    expect(parsed.households[0]!.guests[0]).toMatchObject({ tags: ['a', 'b'], side: 'partner1' });
    expect(parsed.issues).toEqual([
      { row: 5, code: 'unknown_value', field: 'ageGroup', fatal: false },
      { row: 5, code: 'invalid_phone', field: 'phone', fatal: false },
      { row: 6, code: 'missing_name', fatal: true },
    ]);
  });

  it('takes the first column as the name when there is no header', () => {
    const parsed = read([['Іван Петренко'], ['Марія Коваль']]);
    expect(parsed.households).toHaveLength(2);
    expect(parsed.households[0]!.guests[0]).toMatchObject({
      firstName: 'Іван',
      lastName: 'Петренко',
    });
  });

  it('finds duplicates against the list and inside the file', () => {
    const { households } = read([['Петренко Іван'], ['Марія Коваль'], ['марія коваль']]);
    const existing = [{ firstName: 'Іван', lastName: 'Петренко' }];
    expect(findDuplicates(households, existing).map((d) => [d.row, d.kind])).toEqual([
      [1, 'existing'],
      [3, 'file'],
    ]);
    expect(withoutExisting(households, existing)).toHaveLength(2);
  });
});

describe('values', () => {
  it('reads phones of both countries', () => {
    expect(parsePhone('600 123 456', 'PL')).toBe('+48600123456');
    expect(parsePhone('067 123 45 67', 'UA')).toBe('+380671234567');
    expect(parsePhone('380671234567', 'PL')).toBe('+380671234567');
    expect(parsePhone('12', 'UA')).toBeNull();
  });

  it('keeps only an age group', () => {
    expect(['1', '7', '15', '30', 'niemowlę', '?'].map(parseAgeGroup)).toEqual([
      'infant',
      'child',
      'teen',
      'adult',
      'infant',
      null,
    ]);
  });

  it('suggests timezone and currency', () => {
    expect(suggestForCity(' kraków ')).toMatchObject({
      timezone: 'Europe/Warsaw',
      currency: 'PLN',
      known: true,
    });
    expect(suggestForCity('Львів', 'pl')).toMatchObject({ currency: 'UAH' });
    expect(suggestForCity('Nowhere', 'pl')).toMatchObject({ currency: 'PLN', known: false });
  });
});

describe('file decoding', () => {
  // Byte values of the two legacy code pages, spelled out so the test needs no encoder.
  const cp1251 = Uint8Array.of(0xb2, 0xec, 0x92, 0xff, 0x3b, 0xcc, 0xe0, 0xf0, 0xb3, 0xff);
  const cp1250 = Uint8Array.from([
    ...Buffer.from('Imi'),
    0xea,
    ...Buffer.from(';Za'),
    0xbf,
    0xf3,
    ...Buffer.from('lw'),
  ]);

  it('tells UTF-8, Cyrillic and Polish code pages apart', () => {
    expect(decodeText(cp1251)).toEqual({ text: 'Ім’я;Марія', encoding: 'windows-1251' });
    expect(decodeText(cp1250)).toEqual({ text: 'Imię;Zażólw', encoding: 'windows-1250' });
    expect(decodeText(Buffer.from('\uFEFFІм’я'))).toEqual({ text: 'Ім’я', encoding: 'utf-8' });
    expect(decodeText(Buffer.from('\uFEFFІм', 'utf16le'))).toEqual({
      text: 'Ім',
      encoding: 'utf-16le',
    });
  });

  it('detects the delimiter from the header line', () => {
    expect(detectDelimiter('a;b;"c,d,e"\n1;2;3')).toBe(';');
    expect(detectDelimiter('a\tb\n')).toBe('\t');
    expect(detectDelimiter('name\n')).toBe(',');
  });
});

describe('cells of an exported list', () => {
  it('guards formulas and reads its own guard back', () => {
    expect(csvLine(['=1+1', '+380671234567', '-x', '@a', 'a,b', 'ok'])).toBe(
      `'=1+1,'+380671234567,'-x,'@a,"a,b",ok\r\n`,
    );
    const rows = [
      ['First name', 'Phone'],
      ['Ivan', "'+380671234567"],
    ];
    const [household] = mapRows(rows, guessShape(rows), 'UA', limits).households;
    expect(household!.phoneE164).toBe('+380671234567');
  });
});

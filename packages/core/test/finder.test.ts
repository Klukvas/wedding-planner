import { describe, expect, it } from 'vitest';
import { distance, findPeople, finderState, phoneticKeys } from '../src/finder/index.js';

const people = [
  ['Олена', 'Щербак'],
  ['Євген', 'Коваленко'],
  ['Мар’яна', 'Дем’яненко'],
  ['Łukasz', 'Wiśniewski'],
  ['Михайло', 'Шевчук'],
  ['Юлія', 'Савицька'],
  ['Katarzyna', 'Dąbrowska'],
  ['Małgorzata', 'Wójcik'],
  ['Сергій', 'Ковальчук'],
  ['Анна-Марія', 'Грушевська'],
].map(([firstName, lastName], i) => ({ id: `g${i}`, firstName: firstName!, lastName: lastName! }));

const options = { limit: 3, minLength: 3 };
const first = (query: string) => {
  const [match] = findPeople(query, people, options);
  return match && `${match.person.firstName} ${match.person.lastName}`;
};

describe('phonetic keys', () => {
  it.each([
    ['Щербак', 'Shcherbak', 'Szczerbak'],
    ['Євген', 'Yevhen', 'Jewhen', 'Евген'],
    ['Шевчук', 'Shevchuk', 'Szewczuk'],
    ['Савицький', 'Savytskyi', 'Sawicki', 'Савицкий'],
    ['Мар’яна', "Мар'яна", 'Марьяна', 'Maryana', 'Marjana'],
  ])('gives %s and its spellings a common key', (...spellings) => {
    const [head, ...rest] = spellings.map((word) => phoneticKeys(word));
    for (const keys of rest) expect(keys.some((key) => head!.includes(key))).toBe(true);
  });
});

describe('finding a guest', () => {
  it.each([
    ['Щербак', 'Олена Щербак'],
    ['Shcherbak', 'Олена Щербак'],
    ['Szczerbak', 'Олена Щербак'],
    ['щерб', 'Олена Щербак'],
    ['Yevhen', 'Євген Коваленко'],
    ['Jewhen', 'Євген Коваленко'],
    ['Евгений', 'Євген Коваленко'],
    ['kovalenko yevhen', 'Євген Коваленко'],
    ['Демяненко', 'Мар’яна Дем’яненко'],
    ["Mar'yana", 'Мар’яна Дем’яненко'],
    ['Lukasz', 'Łukasz Wiśniewski'],
    ['Лукаш Вишневський', 'Łukasz Wiśniewski'],
    ['Wisniewski', 'Łukasz Wiśniewski'],
    ['Mykhailo', 'Михайло Шевчук'],
    ['Shevchuk M', 'Михайло Шевчук'],
    ['Szewczuk', 'Михайло Шевчук'],
    ['Юлия Савицкая', 'Юлія Савицька'],
    ['Sawicka', 'Юлія Савицька'],
    ['Катажина Домбровська', 'Katarzyna Dąbrowska'],
    ['Dabrowska', 'Katarzyna Dąbrowska'],
    ['Malgorzata Wojcik', 'Małgorzata Wójcik'],
    ['Serhii Kovalchuk', 'Сергій Ковальчук'],
    ['Марія Грушевська', 'Анна-Марія Грушевська'],
    ['Коваленок', 'Євген Коваленко'],
    ['Шевчкю', 'Михайло Шевчук'],
  ])('%s finds %s', (query, name) => expect(first(query)).toBe(name));

  it('needs three letters and two sounds', () => {
    for (const query of ['Ол', 'О', '12345', 'Shch', 'щ', 'a b c']) {
      expect(findPeople(query, people, options)).toEqual([]);
    }
  });

  it('requires every word to be part of the same name', () => {
    expect(findPeople('Олена Коваленко', people, options)).toEqual([]);
    expect(findPeople('Щербак Щербак', people, options)).toEqual([]);
  });

  it('does not match unrelated names', () => {
    for (const query of ['Петро', 'Nowak', 'zzzz', 'ковбаса']) {
      expect(findPeople(query, people, options)).toEqual([]);
    }
  });

  it('returns at most the limit, closest first', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `n${i}`,
      firstName: 'Олена',
      lastName: `Мельник${'абвгд'[i % 5]}`,
    }));
    const exact = { id: 'x', firstName: 'Олена', lastName: 'Мельник' };
    const found = findPeople('Олена Мельник', [...many, exact], options);
    expect(found).toHaveLength(3);
    expect(found[0]!.person.id).toBe('x');
  });

  it('counts swapped letters once', () => {
    expect(distance('abcd', 'abdc')).toBe(1);
    expect(distance('abc', '')).toBe(3);
  });
});

describe('finder window', () => {
  const events = [{ date: '2030-03-31' }];
  const around = { daysBefore: 1, daysAfter: 2 };
  const at = (instant: string, zone = 'Europe/Warsaw') =>
    finderState(events, zone, new Date(instant), around);

  it('runs from the start of the day before to the end of the second day after', () => {
    // Warsaw leaves winter time on 31 March 2030: the window still follows local dates.
    expect(at('2030-03-29T22:59:59Z').state).toBe('not_yet');
    expect(at('2030-03-29T23:00:00Z').state).toBe('open');
    expect(at('2030-04-02T21:59:59Z').state).toBe('open');
    expect(at('2030-04-02T22:00:00Z').state).toBe('ended');
  });

  it('tells when it opens and counts in the wedding zone', () => {
    expect(at('2030-03-01T00:00:00Z').opensOn).toBe('2030-03-30');
    expect(at('2030-03-29T22:30:00Z', 'Europe/Kyiv').state).toBe('open');
  });

  it('opens for each event of the wedding', () => {
    const two = [{ date: '2030-06-01' }, { date: '2030-06-08' }];
    const state = (now: string) => finderState(two, 'UTC', new Date(now), around);
    expect(state('2030-06-01T12:00:00Z').open).toEqual([two[0]]);
    expect(state('2030-06-05T12:00:00Z')).toMatchObject({
      state: 'not_yet',
      opensOn: '2030-06-07',
    });
  });
});

import { describe, expect, it } from 'vitest';
import {
  distance,
  findPeople,
  finderState,
  FUZZY_CELL_BUDGET,
  phoneticKeys,
} from '../src/finder/index.js';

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

  describe('a hostile guest list', () => {
    const guests = (count: number, name: (i: number) => [string, string]) =>
      Array.from({ length: count }, (_, i) => {
        const [firstName, lastName] = name(i);
        return { id: `h${i}`, firstName, lastName };
      });
    const letters = (i: number) =>
      [...i.toString(26)].map((d) => 'abdefhiklmnoprstuvzabdefhi'[parseInt(d, 26)]).join('');

    it('does not try every combination of the words of a long name', () => {
      const long = 'a '.repeat(40).trim();
      const meter = { cells: 0 };
      const started = performance.now();
      const people = guests(1500, () => [long, long]);
      expect(findPeople('a a a xyz', people, { ...options, meter })).toEqual([]);
      expect(performance.now() - started).toBeLessThan(2000);
    }, 5000);

    it('stops the fuzzy comparison at a fixed amount of work', () => {
      // Every word is different and close enough to the query to be worth comparing.
      const people = guests(1500, (i) => {
        const words = Array.from(
          { length: 8 },
          (_, k) => `chrzchrzchrzchrz${letters(i * 8 + k)}`,
        ).join(' ');
        return [words.slice(0, 80), words.slice(-80)];
      });
      people.push({ id: 'exact', firstName: 'Олена', lastName: 'Щербак' });
      const meter = { cells: 0 };
      findPeople('chrzchrzchrzchrx chrzchrzchrzchry chrzchrx', people, { ...options, meter });
      expect(meter.cells).toBeGreaterThan(0);
      // One comparison may finish after the budget is reached, never more.
      expect(meter.cells).toBeLessThan(FUZZY_CELL_BUDGET + 1000);
      // Spending the budget costs typo tolerance only; an exact name is still found.
      expect(findPeople('Щербак', people, options)[0]?.person.id).toBe('exact');
    }, 20_000);

    it('looks at the first words of a name only', () => {
      const people = [{ id: 'w', firstName: 'Ab Cd Ef Gh Щербак', lastName: 'Мельник' }];
      expect(findPeople('Мельник', people, options)).toHaveLength(1);
      expect(findPeople('Щербак', people, options)).toEqual([]);
    });

    it('cuts a word that no name is that long', () => {
      const word = 'абвгдежзиклмнопрстуфхцчшщ'.repeat(3);
      const people = [{ id: 'l', firstName: 'Олена', lastName: word }];
      expect(findPeople(word.slice(0, 30), people, options)).toHaveLength(1);
    });
  });

  it('can be narrowed to whole names, without typos or beginnings', () => {
    const exact = (query: string) => findPeople(query, people, { ...options, exactOnly: true });
    for (const query of ['Щербак', 'Shcherbak', 'Олена Щербак']) {
      expect(exact(query).map((m) => m.person.lastName)).toEqual(['Щербак']);
    }
    for (const query of ['щерб', 'Щербка', 'Коваленок']) expect(exact(query)).toEqual([]);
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

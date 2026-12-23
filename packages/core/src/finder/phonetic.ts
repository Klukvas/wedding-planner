/**
 * One phonetic key for a name, however it was typed: Ukrainian or Russian Cyrillic, Polish or
 * English transliteration, with or without diacritics. Both the guest's name and the query go
 * through it, so only the agreement of the two matters, not linguistic exactness.
 *
 * Keys use a small alphabet of their own: S (ш), C (ч), Z (ж), Q (щ), T (ц).
 */

const CYRILLIC: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'h',
  ґ: 'h',
  д: 'd',
  е: 'e',
  є: 'e',
  ё: 'e',
  ж: 'Z',
  з: 'z',
  и: 'i',
  і: 'i',
  ї: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'T',
  ч: 'C',
  ш: 'S',
  щ: 'Q',
  ъ: '',
  ы: 'i',
  ь: '',
  э: 'e',
  ю: 'iu',
  я: 'ia',
};

/**
 * Latin spellings, longest first. More than one reading means the letters are ambiguous
 * ("ch" is ч in English and х in Polish), so each reading gives a key of its own.
 */
const LATIN: readonly (readonly [string, readonly string[]])[] = [
  ['szcz', ['Q']],
  ['shch', ['Q']],
  ['sch', ['S']],
  ['tch', ['C']],
  ['sz', ['S']],
  ['sh', ['S']],
  ['cz', ['C']],
  ['ch', ['C', 'h']],
  ['ck', ['k', 'Tk']],
  ['zh', ['Z']],
  ['rz', ['Z', 'rz']],
  ['kh', ['h']],
  ['ts', ['T']],
  ['tz', ['T']],
  ['ph', ['f']],
  ['th', ['t']],
  ['c', ['T', 'k']],
  ['g', ['h']],
  ['j', ['i']],
  ['y', ['i']],
  ['q', ['k']],
  ['w', ['v']],
  ['x', ['ks']],
  ['ą', ['on', 'a']],
  ['ę', ['en', 'e']],
  ['ć', ['T', 'C']],
  ['ś', ['s', 'S']],
  ['ź', ['z', 'Z']],
  ['ż', ['Z', 'z']],
  ['ó', ['u', 'o']],
  ['ł', ['l']],
];

const MAX_VARIANTS = 8;
const APOSTROPHES = /['’ʼ`´‘"]/g;

const tidy = (key: string): string =>
  key
    .replace(/o(n)(?=[bp])/g, 'om')
    .replace(/e(n)(?=[bp])/g, 'em')
    .replace(/ts/g, 'T')
    .replace(/ie/g, 'e')
    .replace(/(.)\1+/g, '$1');

const stripMarks = (letter: string): string => letter.normalize('NFD').replace(/\p{M}/gu, '');

/** The words of a name or query, lower case, without apostrophes; hyphens separate words. */
export function nameWords(value: string): string[] {
  return value
    .normalize('NFC')
    .toLocaleLowerCase('uk')
    .replace(APOSTROPHES, '')
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
}

/** Every reading of one word, most likely first. */
export function phoneticKeys(word: string): string[] {
  const text = word.normalize('NFC').toLocaleLowerCase('uk').replace(APOSTROPHES, '');
  let keys = [''];
  const append = (readings: readonly string[]) => {
    const next: string[] = [];
    for (const reading of readings) {
      for (const key of keys) next.push(key + reading);
    }
    keys = [...new Set(next)].slice(0, MAX_VARIANTS);
  };

  let at = 0;
  while (at < text.length) {
    const letter = text[at]!;
    const cyrillic = CYRILLIC[letter];
    if (cyrillic !== undefined) {
      append([cyrillic]);
      at += 1;
      continue;
    }
    const rule = LATIN.find(([spelling]) => text.startsWith(spelling, at));
    if (rule) {
      append(rule[1]);
      at += rule[0].length;
      continue;
    }
    append([stripMarks(letter)]);
    at += 1;
  }
  return [...new Set(keys.map(tidy))];
}

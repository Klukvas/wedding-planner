import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { emailSchema, toE164 } from '../contracts/common.js';
import type { Country } from './cities.js';
import { foldText } from './names.js';
import type { ImportAgeGroup, ImportSide } from './import-types.js';

/**
 * A number written out with its country code is taken when its length fits: numbering plans
 * grow faster than the library's tables.
 */
const international = (value: string): string | null => {
  if (!/^\+[\d\s().-]+$/.test(value)) return null;
  const parsed = parsePhoneNumberFromString(value);
  return parsed?.isPossible() ? parsed.number : null;
};

/** Accepts a number typed nationally, internationally or without the leading plus. */
export function parsePhone(value: string, country: Country): string | null {
  const trimmed = value.trim();
  if (trimmed.length > 32) return null;
  const other: Country = country === 'UA' ? 'PL' : 'UA';
  return (
    toE164(trimmed, country) ??
    toE164(trimmed, other) ??
    (/^\d{11,15}$/.test(trimmed) ? toE164(`+${trimmed}`, country) : null) ??
    international(trimmed)
  );
}

export function parseEmail(value: string): string | null {
  const parsed = emailSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const table = <T>(entries: [T, string[]][]): Map<string, T> =>
  new Map(entries.flatMap(([value, words]) => words.map((word) => [foldText(word), value])));

const AGES = table<ImportAgeGroup>([
  ['adult', ['дорослий', 'доросла', 'дорослі', 'dorosły', 'dorosła', 'adult']],
  ['infant', ['немовля', '0-3', '0–3', 'малюк', 'niemowlę', 'infant', 'baby']],
  ['child', ['дитина', 'дит', 'дит.', 'діти', '4-12', '4–12', 'dziecko', 'dz.', 'child', 'kid']],
  [
    'teen',
    ['підліток', '13-17', '13–17', 'nastolatek', 'nastolatka', 'młodzież', 'teen', 'teenager'],
  ],
]);

export function ageGroupForYears(years: number): ImportAgeGroup {
  if (years <= 3) return 'infant';
  if (years <= 12) return 'child';
  return years <= 17 ? 'teen' : 'adult';
}

/** A word such as "dziecko" or an age such as "5 років"; the age itself is never kept. */
export function parseAgeGroup(value: string): ImportAgeGroup | null {
  const folded = foldText(value);
  const known = AGES.get(folded);
  if (known) return known;
  const years = /^(\d{1,2})\s*(р|р\.|рік|роки|років|лет|lat|lata|rok|y|yo|years?)?$/.exec(folded);
  return years ? ageGroupForYears(Number(years[1])) : null;
}

const SIDES = table<ImportSide>([
  [
    'partner1',
    ['наречена', 'нареченої', 'panna młoda', 'młoda', 'pani młoda', 'bride', 'partner1', '1'],
  ],
  ['partner2', ['наречений', 'нареченого', 'pan młody', 'młody', 'groom', 'partner2', '2']],
  ['both', ['обоє', 'спільні', 'обидва', 'oboje', 'wspólni', 'both', 'shared']],
]);

export const parseSide = (value: string): ImportSide | null => SIDES.get(foldText(value)) ?? null;

const YES = new Set(
  ['так', 'да', '+', '1', 'tak', 'yes', 'y', 'true', 'x', 'х'].map((word) => foldText(word)),
);
const NO = new Set(['ні', 'нет', '-', '0', 'nie', 'no', 'n', 'false'].map((w) => foldText(w)));

export function parseFlag(value: string): boolean | null {
  const folded = foldText(value);
  if (YES.has(folded)) return true;
  return NO.has(folded) ? false : null;
}

const LANGUAGES = table<'uk' | 'pl' | 'en'>([
  ['uk', ['uk', 'ua', 'українська', 'ukraiński', 'ukrainian']],
  ['pl', ['pl', 'польська', 'polski', 'polish']],
  ['en', ['en', 'англійська', 'angielski', 'english']],
]);

export const parseLanguage = (value: string) => LANGUAGES.get(foldText(value)) ?? null;

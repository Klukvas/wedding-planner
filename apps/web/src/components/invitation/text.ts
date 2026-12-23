import type { Locale } from '@wp/config/locales';
import type { LocalizedText } from '@wp/core/contracts/events';
import { LOCALES } from '@wp/config/locales';

const TAGS: Record<Locale, string> = { uk: 'uk-UA', pl: 'pl-PL', en: 'en-GB' };

/** Couple-entered text: the reader's language, then the wedding's, then whatever exists. */
export function localized(
  value: LocalizedText | null | undefined,
  locale: Locale,
  fallback: Locale,
): string | null {
  if (!value) return null;
  for (const key of [locale, fallback, ...LOCALES]) if (value[key]) return value[key]!;
  return null;
}

export const nameList = (names: readonly string[], locale: Locale): string =>
  new Intl.ListFormat(TAGS[locale], { type: 'conjunction' }).format(names);

const wallClock = (date: string, locale: Locale, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(TAGS[locale], { ...options, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );

/** "1 травня": deadlines and the days of later events. A day never parts from its month. */
export const dayMonth = (date: string, locale: Locale): string =>
  wallClock(date, locale, { day: 'numeric', month: 'long' }).replace(/ /g, '\u00a0');

export function weekday(date: string, locale: Locale): string {
  const name = wallClock(date, locale, { weekday: 'long' });
  return name.charAt(0).toLocaleUpperCase(TAGS[locale]) + name.slice(1);
}

/**
 * Ties the last two words of every line, so no word is left alone under a paragraph. Long pairs
 * stay loose: together they would not fit a narrow card.
 */
export const noWidow = (text: string): string =>
  text.replace(/(\S+) (\S+)[ \t]*$/gm, (pair, before: string, last: string) =>
    before.length + last.length <= 18 ? `${before}\u00a0${last}` : pair,
  );

interface Named {
  id: string;
  firstName: string;
  lastName: string;
}

/** First names, with the surname only where two people of the household share one. */
export function shortNames<T extends Named>(people: readonly T[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const p of people) count.set(p.firstName, (count.get(p.firstName) ?? 0) + 1);
  return new Map(
    people.map((p) => [
      p.id,
      count.get(p.firstName)! > 1 && p.lastName ? `${p.firstName} ${p.lastName}` : p.firstName,
    ]),
  );
}

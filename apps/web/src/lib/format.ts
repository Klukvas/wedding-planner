import type { Locale } from '@wp/config/locales';

const TAGS: Record<Locale, string> = { uk: 'uk-UA', pl: 'pl-PL', en: 'en-GB' };

// Wall-clock dates are formatted as UTC so that no zone can move them to a neighbouring day.
const format = (date: string, locale: Locale, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(TAGS[locale], { ...options, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );

const year = (text: string) =>
  // "2027 р." reads as officialese; the stationery writes the bare year.
  text.replace(/[\s ]р\.?$/, '');

/** "12 червня 2027" */
export const longDate = (date: string, locale: Locale): string =>
  year(format(date, locale, { day: 'numeric', month: 'long', year: 'numeric' }));

/** "12 червня 2027, субота" */
export const longDateWithWeekday = (date: string, locale: Locale): string =>
  `${longDate(date, locale)}, ${format(date, locale, { weekday: 'long' })}`;

/** Whole days from one wall-clock date to another. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

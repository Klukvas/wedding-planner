import type { Locale } from '@wp/config/locales';
import type { Currency } from '@wp/core/money';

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

/** "26 грудня о 14:05" on the clock of the given zone. */
export const momentIn = (iso: string, locale: Locale, timeZone: string): string =>
  new Intl.DateTimeFormat(TAGS[locale], {
    timeZone,
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));

/**
 * Money is written by these rules and not by Intl: Node and browsers carry different currency
 * data, so a server would render "₴" where the browser hydrates "грн".
 */
const MONEY: Record<
  Locale,
  {
    group: string;
    decimal: string;
    /** Polish leaves four digits together: "1000", but "12 500". */
    groupFrom: number;
    write: (number: string, currency: Currency) => string;
  }
> = {
  uk: {
    group: '\u00a0',
    decimal: ',',
    groupFrom: 4,
    write: (n, c) => `${n}\u00a0${{ UAH: 'грн', PLN: 'zł', EUR: '€', USD: '$' }[c]}`,
  },
  pl: {
    group: '\u00a0',
    decimal: ',',
    groupFrom: 5,
    write: (n, c) => `${n}\u00a0${{ UAH: 'UAH', PLN: 'zł', EUR: '€', USD: 'USD' }[c]}`,
  },
  en: {
    group: ',',
    decimal: '.',
    groupFrom: 4,
    write: (n, c) => `${{ UAH: 'UAH\u00a0', PLN: 'PLN\u00a0', EUR: '€', USD: '$' }[c]}${n}`,
  },
};

/** "12 500 грн"; minor units are shown only when there are any. */
export function formatAmount(amountMinor: number, currency: Currency, locale: Locale): string {
  const { group, decimal, groupFrom, write } = MONEY[locale];
  const absolute = Math.abs(amountMinor);
  const rest = absolute % 100;
  let whole = String((absolute - rest) / 100);
  if (whole.length >= groupFrom) whole = whole.replace(/\B(?=(\d{3})+$)/g, group);
  const number = rest ? `${whole}${decimal}${String(rest).padStart(2, '0')}` : whole;
  return `${amountMinor < 0 ? '-' : ''}${write(number, currency)}`;
}

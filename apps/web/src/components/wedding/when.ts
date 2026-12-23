import type { Locale } from '@wp/config/locales';

const TAGS: Record<Locale, string> = { uk: 'uk-UA', pl: 'pl-PL', en: 'en-GB' };

const dayOf = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(at);

const capital = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** "Today, 09:14", "Yesterday, 21:40", "3 May, 18:02" in the wedding timezone. */
export function when(iso: string, locale: Locale, timeZone: string, now = new Date()): string {
  const at = new Date(iso);
  const tag = TAGS[locale];
  const time = new Intl.DateTimeFormat(tag, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);
  const days = Math.round(
    (Date.parse(dayOf(at, timeZone)) - Date.parse(dayOf(now, timeZone))) / 86_400_000,
  );
  const day =
    days === 0 || days === -1
      ? capital(new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }).format(days, 'day'))
      : new Intl.DateTimeFormat(tag, { timeZone, day: 'numeric', month: 'short' }).format(at);
  return `${day}, ${time}`;
}

/** "12 червня" for a wall-clock date. */
export const dayMonth = (date: string, locale: Locale): string =>
  new Intl.DateTimeFormat(TAGS[locale], {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));

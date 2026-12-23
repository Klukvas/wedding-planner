import type { Locale } from '@wp/config/locales';

/** Each language names itself, so these are the same in every dictionary. */
export const LOCALE_NAMES: Record<Locale, { name: string; short: string }> = {
  uk: { name: 'Українська', short: 'Укр' },
  pl: { name: 'Polski', short: 'Pl' },
  en: { name: 'English', short: 'En' },
};

import { DEFAULT_LOCALE, isLocale, type Locale } from '@wp/config/locales';

/** Request header through which the proxy tells rendering which locale to use. */
export const LOCALE_HEADER = 'x-wp-locale';

/** Explicit choice (cookie) first, then the browser languages in their order of preference. */
export function negotiateLocale(cookie: string | undefined, acceptLanguage: string | null): Locale {
  if (isLocale(cookie)) return cookie;
  const preferred = (acceptLanguage ?? '')
    .split(',')
    .map((entry) => {
      const [tag = '', ...params] = entry.trim().split(';');
      const q = params.map((p) => /^\s*q=([\d.]+)/.exec(p)?.[1]).find(Boolean);
      return { language: tag.toLowerCase().split('-')[0], q: q === undefined ? 1 : Number(q) };
    })
    .filter((entry) => entry.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { language } of preferred) if (isLocale(language)) return language;
  return DEFAULT_LOCALE;
}

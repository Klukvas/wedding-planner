/** The public pages and the facts they quote, all taken from configuration. */
import { getFeatures } from '@wp/config/features';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '@wp/config/locales';
import { PLAN_SEED, type PlanKey, type PriceCurrency, type PriceSeed } from '@wp/config/plans';

export const PUBLIC_PAGES = { home: '', studios: '/studios', pricing: '/pricing' } as const;
export type PublicPage = keyof typeof PUBLIC_PAGES;

export const pagePath = (locale: Locale, page: PublicPage) => `/${locale}${PUBLIC_PAGES[page]}`;

/** hreflang alternatives. `/` chooses a language itself, so it is the default of the home page. */
export function languagePaths(page: PublicPage): Record<string, string> {
  return {
    ...Object.fromEntries(LOCALES.map((locale) => [locale, pagePath(locale, page)])),
    'x-default': page === 'home' ? '/' : pagePath(DEFAULT_LOCALE, page),
  };
}

const CURRENCY: Record<Locale, PriceCurrency> = { uk: 'UAH', pl: 'PLN', en: 'USD' };
const TAGS: Record<Locale, string> = { uk: 'uk-UA', pl: 'pl-PL', en: 'en-US' };

export function formatPrice(locale: Locale, amountMinor: number, currency: PriceCurrency): string {
  return new Intl.NumberFormat(TAGS[locale], {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
  }).format(amountMinor / 100);
}

export const plan = (key: PlanKey) => PLAN_SEED.find((entry) => entry.key === key)!;

/** The price in the currency of the language, else in dollars. */
function priceOf(
  key: PlanKey,
  locale: Locale,
  interval: PriceSeed['interval'],
): PriceSeed | undefined {
  const prices = plan(key).prices.filter((price) => price.interval === interval);
  return (
    prices.find((price) => price.currency === CURRENCY[locale]) ??
    prices.find((price) => price.currency === 'USD')
  );
}

export function priceLabel(
  locale: Locale,
  key: PlanKey,
  interval: PriceSeed['interval'],
): string | null {
  const price = priceOf(key, locale, interval);
  return price ? formatPrice(locale, price.amountMinor, price.currency) : null;
}

export const freeLabel = (locale: Locale) => formatPrice(locale, 0, CURRENCY[locale]);

export const features = () => getFeatures();

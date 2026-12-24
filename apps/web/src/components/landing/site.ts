/** The public pages and the facts they quote, all taken from configuration. */
import { getFeatures } from '@wp/config/features';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '@wp/config/locales';
import {
  PLAN_SEED,
  type PlanKey,
  type PlanSeed,
  type PriceCurrency,
  type PriceSeed,
} from '@wp/config/plans';
import { formatAmount } from '../../lib/format';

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

/** `from` is what the API sells now; the seed stands in where nothing was asked. */
export const plan = (key: PlanKey, from: readonly PlanSeed[] = PLAN_SEED) =>
  from.find((entry) => entry.key === key)!;

/** The price in the currency of the language, else in dollars. */
function priceOf(
  key: PlanKey,
  locale: Locale,
  interval: PriceSeed['interval'],
  from: readonly PlanSeed[],
): PriceSeed | undefined {
  const prices = plan(key, from).prices.filter((price) => price.interval === interval);
  return (
    prices.find((price) => price.currency === CURRENCY[locale]) ??
    prices.find((price) => price.currency === 'USD')
  );
}

export function priceLabel(
  locale: Locale,
  key: PlanKey,
  interval: PriceSeed['interval'],
  from: readonly PlanSeed[] = PLAN_SEED,
): string | null {
  const price = priceOf(key, locale, interval, from);
  return price ? formatAmount(price.amountMinor, price.currency, locale) : null;
}

export const freeLabel = (locale: Locale) => formatAmount(0, CURRENCY[locale], locale);

export const features = () => getFeatures();

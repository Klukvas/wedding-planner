/** The public pages and the facts they quote, all taken from configuration. */
import { getFeatures } from '@wp/config/features';
import { DEFAULT_LOCALE, LOCALES, type Locale } from '@wp/config/locales';
import type { PlanKey, PlanSeed, PriceCurrency, PriceSeed } from '@wp/config/plans';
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

/** Every plan is sold in dollars, whatever the language: Creem takes only USD and EUR. */
const CURRENCY: PriceCurrency = 'USD';

export const plan = (key: PlanKey, from: readonly PlanSeed[]) =>
  from.find((entry) => entry.key === key)!;

function priceOf(
  key: PlanKey,
  interval: PriceSeed['interval'],
  from: readonly PlanSeed[],
): PriceSeed | undefined {
  return plan(key, from).prices.find(
    (price) => price.interval === interval && price.currency === CURRENCY,
  );
}

export function priceLabel(
  locale: Locale,
  key: PlanKey,
  interval: PriceSeed['interval'],
  from: readonly PlanSeed[],
): string | null {
  const price = priceOf(key, interval, from);
  return price ? formatAmount(price.amountMinor, price.currency, locale) : null;
}

export const freeLabel = (locale: Locale) => formatAmount(0, CURRENCY, locale);

export const features = () => getFeatures();

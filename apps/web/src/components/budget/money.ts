'use client';

import { formatMoney, type Currency } from '@wp/core/money';
import { useLocale } from 'next-intl';

const TAGS: Record<string, string> = { uk: 'uk-UA', pl: 'pl-PL', en: 'en-GB' };

export function useMoney(currency: Currency): (amountMinor: number) => string {
  const locale = useLocale();
  return (amountMinor) => formatMoney({ amountMinor, currency }, TAGS[locale] ?? locale);
}

/** What goes back into a field: figures only, so it parses to the same amount. */
export const amountInput = (minor: number | null): string =>
  minor === null ? '' : minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2);

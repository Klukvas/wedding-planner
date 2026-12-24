'use client';

import type { Locale } from '@wp/config/locales';
import type { Currency } from '@wp/core/money';
import { useLocale } from 'next-intl';
import { formatAmount } from '@/lib/format';

export function useMoney(currency: Currency): (amountMinor: number) => string {
  const locale = useLocale() as Locale;
  return (amountMinor) => formatAmount(amountMinor, currency, locale);
}

/** What goes back into a field: figures only, so it parses to the same amount. */
export const amountInput = (minor: number | null): string =>
  minor === null ? '' : minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2);

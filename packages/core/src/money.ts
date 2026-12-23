export const CURRENCIES = ['UAH', 'PLN', 'EUR', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

export interface Money {
  amountMinor: number;
  currency: Currency;
}

const assertMinor = (value: number) => {
  if (!Number.isSafeInteger(value)) throw new RangeError(`Not an integer amount: ${value}`);
};

export function money(amountMinor: number, currency: Currency): Money {
  assertMinor(amountMinor);
  return { amountMinor, currency };
}

export function sumMinor(values: readonly number[]): number {
  return values.reduce((total, value) => {
    assertMinor(value);
    const next = total + value;
    assertMinor(next);
    return next;
  }, 0);
}

export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new RangeError('Currency mismatch');
  return money(sumMinor([a.amountMinor, b.amountMinor]), a.currency);
}

/** All supported currencies have two minor digits. */
export function formatMoney(value: Money, locale: string): string {
  const whole = value.amountMinor % 100 === 0;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: value.currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(value.amountMinor / 100);
}

/** Parses user input such as "1 250,50" into minor units; null when it is not an amount. */
export function parseAmount(input: string): number | null {
  const normalized = input.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

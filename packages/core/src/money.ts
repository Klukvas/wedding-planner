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

/**
 * Money is written by these rules and not by Intl: Node and browsers carry different currency
 * data, so a server would render "₴" where the browser hydrates "грн". The rules are in
 * design/system.md.
 */
const STYLES = {
  uk: {
    group: '\u00a0',
    decimal: ',',
    groupFrom: 4,
    symbols: { UAH: '₴', PLN: 'zł', EUR: '€', USD: '$' },
    write: (n: string, sign: string) => `${n}\u00a0${sign}`,
  },
  pl: {
    group: '\u00a0',
    decimal: ',',
    /** Polish leaves four digits together: "1000", but "12 500". */
    groupFrom: 5,
    symbols: { UAH: 'UAH', PLN: 'zł', EUR: '€', USD: 'USD' },
    write: (n: string, sign: string) => `${n}\u00a0${sign}`,
  },
  en: {
    group: ',',
    decimal: '.',
    groupFrom: 4,
    symbols: { UAH: 'UAH', PLN: 'PLN', EUR: '€', USD: '$' },
    // A sign stands against the figure, a code is a word of its own.
    write: (n: string, sign: string) => (sign.length > 1 ? `${sign}\u00a0${n}` : `${sign}${n}`),
  },
};

/**
 * "12 500 ₴"; minor units are shown only when there are any. All supported currencies have two.
 * A currency we do not sell, which a provider may still report, is written by its code.
 */
export function formatMoney(
  value: { amountMinor: number; currency: string },
  locale: string,
): string {
  const language = locale.slice(0, 2);
  const { group, decimal, groupFrom, symbols, write } =
    STYLES[language === 'uk' || language === 'pl' ? language : 'en'];
  const absolute = Math.abs(value.amountMinor);
  const rest = absolute % 100;
  let whole = String((absolute - rest) / 100);
  if (whole.length >= groupFrom) whole = whole.replace(/\B(?=(\d{3})+$)/g, group);
  const number = rest ? `${whole}${decimal}${String(rest).padStart(2, '0')}` : whole;
  const sign = (symbols as Record<string, string>)[value.currency] ?? value.currency;
  return `${value.amountMinor < 0 ? '-' : ''}${write(number, sign)}`;
}

/** Parses user input such as "1 250,50" into minor units; null when it is not an amount. */
export function parseAmount(input: string): number | null {
  const normalized = input.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

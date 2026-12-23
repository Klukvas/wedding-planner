import { CURRENCIES } from '@wp/core/money';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatAmount } from '../src/lib/format';

const text = (locale: 'uk' | 'pl' | 'en', minor: number) =>
  Object.fromEntries(CURRENCIES.map((c) => [c, formatAmount(minor, c, locale)]));

// Node and browsers ship different currency data ("₴" against "грн"), so the text a server
// renders and a browser hydrates must not come from either.
describe('money text', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is written the same for every locale and currency', () => {
    expect(text('uk', 1_250_000)).toEqual({
      UAH: '12\u00a0500\u00a0грн',
      PLN: '12\u00a0500\u00a0zł',
      EUR: '12\u00a0500\u00a0€',
      USD: '12\u00a0500\u00a0$',
    });
    expect(text('pl', 1_250_000)).toEqual({
      UAH: '12\u00a0500\u00a0UAH',
      PLN: '12\u00a0500\u00a0zł',
      EUR: '12\u00a0500\u00a0€',
      USD: '12\u00a0500\u00a0USD',
    });
    expect(text('en', 1_250_000)).toEqual({
      UAH: 'UAH\u00a012,500',
      PLN: 'PLN\u00a012,500',
      EUR: '€12,500',
      USD: '$12,500',
    });
  });

  it('groups and rounds by its own rules', () => {
    expect(formatAmount(123_456_705, 'UAH', 'uk')).toBe('1\u00a0234\u00a0567,05\u00a0грн');
    expect(formatAmount(100_000, 'PLN', 'pl')).toBe('1000\u00a0zł');
    expect(formatAmount(100_000, 'UAH', 'uk')).toBe('1\u00a0000\u00a0грн');
    expect(formatAmount(-550, 'EUR', 'en')).toBe('-€5.50');
    expect(formatAmount(0, 'USD', 'uk')).toBe('0\u00a0$');
  });

  it('does not ask the runtime how to write money', () => {
    vi.stubGlobal('Intl', undefined);
    expect(formatAmount(1_250_000, 'UAH', 'uk')).toBe('12\u00a0500\u00a0грн');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatMoney } from '../src/money.js';

const N = '\u00a0';

/** amount in minor units, currency, then the text in uk, pl and en. */
const TABLE = [
  [99900, 'UAH', `999${N}₴`, `999${N}UAH`, `UAH${N}999`],
  [99900, 'PLN', `999${N}zł`, `999${N}zł`, `PLN${N}999`],
  [2500, 'USD', `25${N}$`, `25${N}USD`, '$25'],
  [2500, 'EUR', `25${N}€`, `25${N}€`, '€25'],
  [100_000, 'UAH', `1${N}000${N}₴`, `1000${N}UAH`, `UAH${N}1,000`],
  [1_250_000, 'PLN', `12${N}500${N}zł`, `12${N}500${N}zł`, `PLN${N}12,500`],
  [123_456_705, 'EUR', `1${N}234${N}567,05${N}€`, `1${N}234${N}567,05${N}€`, '€1,234,567.05'],
  [-550, 'USD', `-5,50${N}$`, `-5,50${N}USD`, '-$5.50'],
  [0, 'UAH', `0${N}₴`, `0${N}UAH`, `UAH${N}0`],
  // Not sold, but a provider may report having charged it.
  [100, 'GBP', `1${N}GBP`, `1${N}GBP`, `GBP${N}1`],
] as const;

describe('money text', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(TABLE)('%i %s', (amountMinor, currency, uk, pl, en) => {
    const value = { amountMinor, currency };
    expect(['uk', 'pl', 'en'].map((locale) => formatMoney(value, locale))).toEqual([uk, pl, en]);
  });

  // A server writes what a browser hydrates, and e-mails say what the screens say.
  it('does not ask the runtime how to write money', () => {
    vi.stubGlobal('Intl', undefined);
    expect(formatMoney({ amountMinor: 99900, currency: 'UAH' }, 'uk-UA')).toBe(`999${N}₴`);
  });
});

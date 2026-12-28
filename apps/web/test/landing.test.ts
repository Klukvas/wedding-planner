import { PLAN_SEED } from '@wp/config/plans';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/landing.json';
import pl from '../../../messages/pl/landing.json';
import uk from '../../../messages/uk/landing.json';
import robots from '../src/app/robots.js';
import {
  freeLabel,
  languagePaths,
  pagePath,
  plan,
  priceLabel,
} from '../src/components/landing/site.js';

const plain = (text: string | null) => text?.replace(/[\u00a0\u202f]/g, ' ');

describe('public prices', () => {
  it('quotes the couple in dollars in every language, from the plan configuration', () => {
    const prices = plan('couple_full', PLAN_SEED).prices;
    expect(prices.map((price) => price.currency)).toEqual(['USD']);
    const amount = prices[0]!.amountMinor / 100;
    expect(plain(priceLabel('uk', 'couple_full', 'once', PLAN_SEED))).toBe(`${amount} $`);
    expect(plain(priceLabel('pl', 'couple_full', 'once', PLAN_SEED))).toBe(`${amount} USD`);
    expect(plain(priceLabel('en', 'couple_full', 'once', PLAN_SEED))).toBe(`$${amount}`);
    expect(plain(freeLabel('uk'))).toBe('0 $');
    expect(plain(freeLabel('pl'))).toBe('0 USD');
    expect(plain(freeLabel('en'))).toBe('$0');
  });

  it('quotes studios in dollars and gives no price to the free plan', () => {
    for (const { key } of PLAN_SEED.filter((p) => p.audience === 'studio')) {
      expect(priceLabel('uk', key, 'month', PLAN_SEED)).toContain('$');
    }
    expect(priceLabel('uk', 'couple_free', 'once', PLAN_SEED)).toBeNull();
  });

  it('never quotes a price in a currency that is no longer sold', () => {
    const legacy = PLAN_SEED.map((entry) =>
      entry.key === 'couple_full'
        ? { ...entry, prices: [{ currency: 'UAH', interval: 'once', amountMinor: 1 } as const] }
        : entry,
    );
    expect(priceLabel('uk', 'couple_full', 'once', legacy)).toBeNull();
  });

  it('tells every language that the prices are in dollars', () => {
    for (const words of [uk, pl, en]) {
      expect(words.pricing.currencyNote).toMatch(/доларах США|dolarach|US dollars/);
      expect(words.pricing.currencyNote).not.toMatch(/грив|złot/i);
    }
  });
});

describe('search engines', () => {
  it('pairs every page with its translations', () => {
    expect(pagePath('pl', 'pricing')).toBe('/pl/pricing');
    expect(languagePaths('home')).toEqual({ uk: '/uk', pl: '/pl', en: '/en', 'x-default': '/' });
    expect(languagePaths('studios')['x-default']).toBe('/uk/studios');
  });

  it('keeps crawlers out of the cabinets but lets messengers preview guest links', () => {
    const { rules, sitemap } = robots();
    const disallow = [rules].flat().flatMap((rule) => rule.disallow ?? []);
    expect(disallow).toContain('/app/');
    expect(disallow.some((path) => path.startsWith('/g') || path.startsWith('/i'))).toBe(false);
    expect(disallow.some((path) => '/uk/studios'.startsWith(path))).toBe(false);
    expect(sitemap).toMatch(/\/sitemap\.xml$/);
  });
});

import { PLAN_SEED } from '@wp/config/plans';
import { describe, expect, it } from 'vitest';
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
  it('quotes the couple in the currency of the language, from the plan configuration', () => {
    const amount = (currency: string) =>
      plan('couple_full', PLAN_SEED).prices.find((p) => p.currency === currency)!.amountMinor / 100;
    expect(plain(priceLabel('uk', 'couple_full', 'once', PLAN_SEED))).toBe(`${amount('UAH')} ₴`);
    expect(plain(priceLabel('pl', 'couple_full', 'once', PLAN_SEED))).toBe(`${amount('PLN')} zł`);
    expect(plain(priceLabel('en', 'couple_full', 'once', PLAN_SEED))).toBe(`$${amount('USD')}`);
    expect(plain(freeLabel('pl'))).toBe('0 zł');
  });

  it('falls back to dollars where a plan is sold only in dollars', () => {
    for (const { key } of PLAN_SEED.filter((p) => p.audience === 'studio')) {
      expect(priceLabel('uk', key, 'month', PLAN_SEED)).toContain('$');
    }
    expect(priceLabel('uk', 'couple_free', 'once', PLAN_SEED)).toBeNull();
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

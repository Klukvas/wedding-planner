import { getFeatures } from '@wp/config/features';
import { LOCALES } from '@wp/config/locales';
import { PLAN_SEED } from '@wp/config/plans';
import type {
  PlanOfferDto,
  PricingDto,
  StudioBillingDto,
  SubscriptionDto,
} from '@wp/core/contracts/billing';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lockedSection } from '../src/components/billing/origin.js';
import { planRows } from '../src/components/billing/plan-rows.js';
import { billed, consequences, inEffect } from '../src/components/billing/studio-rules.js';
import { fileNameFrom } from '../src/components/privacy/download.js';

const offer = (key: string): PlanOfferDto => {
  const seed = PLAN_SEED.find((p) => p.key === key)!;
  return {
    key: seed.key,
    audience: seed.audience,
    limits: seed.limits,
    features: seed.features,
    prices: [],
  } as unknown as PlanOfferDto;
};

const subscription = (status: SubscriptionDto['status'], active: boolean) =>
  ({ status, active }) as SubscriptionDto;

describe('studio subscriptions', () => {
  it('counts what still charges, as the API does', () => {
    expect(billed(subscription('active', true), false)).toBe(true);
    expect(billed(subscription('past_due', false), false)).toBe(true);
    expect(billed(subscription('scheduled_cancel', true), false)).toBe(false);
    expect(billed(subscription('expired', false), false)).toBe(false);
  });

  it('lets a failed first charge be tried again, unless money was taken', () => {
    expect(billed(subscription('incomplete', false), false)).toBe(false);
    expect(billed(subscription('incomplete', false), true)).toBe(true);
  });

  it('says what a smaller plan does to data over its limits', () => {
    const found = consequences(
      offer('studio_brand'),
      offer('studio_start'),
      { activeWeddings: 12, members: 4 },
      true,
    );
    expect(found).toEqual([
      { key: 'weddings', used: 12, limit: 10, count: 2 },
      { key: 'team', used: 4, limit: 1, count: 3 },
      { key: 'halls' },
      { key: 'brand' },
    ]);
  });

  it('has nothing to warn about when everything fits', () => {
    const usage = { activeWeddings: 2, members: 1 };
    expect(consequences(offer('studio_start'), offer('studio_pro'), usage, true)).toEqual([]);
  });
});

describe('what the full plan gives', () => {
  const pricing = { plans: [offer('couple_free'), offer('couple_full')] } as PricingDto;

  it('leaves out rows of switched-off features', () => {
    const keys = (on: Parameters<typeof planRows>[1]) => planRows(pricing, on).map((r) => r.key);
    const everything = { ...getFeatures({}), budget: true };
    expect(keys(everything)).toContain('budget');
    expect(keys({ ...everything, budget: false })).not.toContain('budget');
  });
});

describe('the way back and the saved file', () => {
  it('accepts only known sections from the address', () => {
    expect(lockedSection('print')).toBe('print');
    expect(lockedSection('https://elsewhere.example')).toBeNull();
    expect(lockedSection(undefined)).toBeNull();
  });

  it('takes the name the server gave, or the fallback', () => {
    expect(fileNameFrom('attachment; filename="guests.zip"', 'x.zip')).toBe('guests.zip');
    expect(fileNameFrom(null, 'x.zip')).toBe('x.zip');
  });
});

describe('the studio plan shown on the billing page', () => {
  const start = { planKey: 'studio_start', status: 'active', active: true } as SubscriptionDto;
  const pro = {
    planKey: 'studio_pro',
    status: 'scheduled_cancel',
    active: true,
  } as SubscriptionDto;
  const of = (subscriptions: SubscriptionDto[], latest: SubscriptionDto | null) =>
    inEffect({ subscriptions, subscription: latest } as StudioBillingDto);

  it('is the one whose limits apply, as in the sidebar, not the latest event', () => {
    expect(of([start, pro], start)).toBe(pro);
  });

  it('is the latest when none is in force', () => {
    const lapsed = { ...pro, status: 'expired', active: false } as SubscriptionDto;
    expect(of([lapsed], lapsed)).toBe(lapsed);
    expect(of([], null)).toBeNull();
  });
});

describe('a refunded sum in the payment history', () => {
  it.each(LOCALES)('has its words in %s', (locale) => {
    const url = new URL(`../../../messages/${locale}/billing.json`, import.meta.url);
    const words = JSON.parse(readFileSync(url, 'utf8')) as { history: Record<string, string> };
    expect(words.history.returned).toContain('{amount}');
  });
});

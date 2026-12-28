import { getFeatures } from '@wp/config/features';
import { LOCALES } from '@wp/config/locales';
import { PLAN_SEED } from '@wp/config/plans';
import type {
  CheckoutOpenDetails,
  PaymentDto,
  PlanOfferDto,
  StudioBillingDto,
  SubscriptionDto,
} from '@wp/core/contracts/billing';
import { readFileSync } from 'node:fs';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api/error.js';
import { awaitingPayment, salesDisabled } from '../src/components/billing/checkout.js';
import { CheckoutOpenDialog } from '../src/components/billing/checkout-open-dialog.js';
import { openPageAmount, resumablePayment } from '../src/components/billing/couple-billing.js';
import { lockedSection } from '../src/components/billing/origin.js';
import { planRows } from '../src/components/billing/plan-rows.js';
import { billed, consequences, inEffect } from '../src/components/billing/studio-rules.js';
import { fileNameFrom } from '../src/components/privacy/download.js';

const buttons = vi.hoisted(() => new Map<string, () => void>());
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ footer }: { footer: ReactNode }) => footer,
}));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, onClick }: { children: string; onClick: () => void }) => {
    buttons.set(children, onClick);
    return null;
  },
}));

// Only the pure helpers of the couple page are called: what it renders with stays out.
vi.mock('@/components/ui/inline-error', () => ({}));
vi.mock('@/components/ui/page-header', () => ({}));
vi.mock('@/components/ui/segmented', () => ({}));
vi.mock('@/lib/api/client', () => ({}));
vi.mock('@/lib/format', () => ({}));
vi.mock('../src/components/billing/payments.js', () => ({}));
vi.mock('../src/components/billing/return-status.js', () => ({}));
vi.mock('../src/components/billing/sales-notice.js', () => ({}));
vi.mock('../src/components/billing/use-billing-layout.js', () => ({}));
vi.mock('../src/components/billing/use-checkout.js', () => ({}));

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
  const pricing = { plans: PLAN_SEED };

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

describe('a payment page left open', () => {
  const open: CheckoutOpenDetails = {
    reason: 'checkout_open',
    planKey: 'couple_full',
    interval: 'once',
    currency: 'PLN',
    requestId: 'old',
    expiresAt: '2027-01-01T10:00:00Z',
    url: 'https://example.com/old',
  };

  it('continues at the open URL only once it is ready, without replacing the checkout', () => {
    const assign = vi.fn();
    const onReplace = vi.fn();
    const show = (url: string | null) => {
      buttons.clear();
      renderToStaticMarkup(
        createElement(CheckoutOpenDialog, {
          open: { ...open, url },
          openPlan: 'Full',
          openPrice: '100 PLN',
          nextPrice: '25 USD',
          onReplace,
          onClose: vi.fn(),
        }),
      );
    };
    show(null);
    expect(buttons.has('continue')).toBe(false);
    show(open.url);
    vi.stubGlobal('window', { location: { assign } });
    try {
      buttons.get('continue')!();
      expect(assign).toHaveBeenCalledExactlyOnceWith(open.url);
      expect(onReplace).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is continued only in a currency still on sale; a page in another one is left alone', () => {
    const openedAt = Date.parse('2027-01-01T10:10:00Z');
    const page = (requestId: string, currency: PaymentDto['currency'], createdAt: string) =>
      ({ requestId, status: 'pending', currency, createdAt }) as PaymentDto;
    const hryvnia = page('uah', 'UAH', '2027-01-01T10:00:00Z');
    const dollars = page('usd', 'USD', '2027-01-01T10:05:00Z');
    const usd = [{ currency: 'USD' }];
    expect(resumablePayment([hryvnia], usd, openedAt)).toBeUndefined();
    expect(resumablePayment([hryvnia, dollars], usd, openedAt)).toBe(dollars);
    expect(resumablePayment([hryvnia], [{ currency: 'UAH' }, ...usd], openedAt)).toBe(hryvnia);
    // Older than the provider keeps a page open, or no longer waiting for the money.
    expect(resumablePayment([dollars], usd, openedAt + 30 * 60_000)).toBeUndefined();
    expect(resumablePayment([{ ...dollars, status: 'paid' }], usd, openedAt)).toBeUndefined();
  });

  it('shows the open page at its own amount, also in a currency no longer sold', () => {
    const own = { requestId: 'old', currency: 'UAH', amountMinor: 99_900 } as PaymentDto;
    const other = { requestId: 'new', currency: 'USD', amountMinor: 3_900 } as PaymentDto;
    const usd = [{ currency: 'USD', amountMinor: 3_900 }];
    const page = { requestId: 'old', currency: 'UAH' as const };
    expect(openPageAmount(page, [other, own], usd)).toEqual({
      amountMinor: 99_900,
      currency: 'UAH',
    });
    // Not in the history yet: today's price in its currency, else nothing known.
    expect(openPageAmount({ ...page, currency: 'USD' }, [other], usd)).toEqual({
      amountMinor: 3_900,
      currency: 'USD',
    });
    expect(openPageAmount(page, [other], usd)).toBeNull();
  });

  it('stops polling pending payments when sales close', () => {
    const payments = [{ requestId: 'old', status: 'pending' }] as PaymentDto[];
    expect(awaitingPayment({ salesEnabled: true, payments }, 'old')).toBe(true);
    expect(awaitingPayment({ salesEnabled: false, payments }, 'old')).toBe(false);
    expect(awaitingPayment({ salesEnabled: true, payments }, 'another')).toBe(false);
  });

  it('distinguishes a sales shutdown from another unavailable feature', () => {
    expect(
      salesDisabled(new ApiError('feature_unavailable', 403, { reason: 'sales_disabled' })),
    ).toBe(true);
    expect(
      salesDisabled(new ApiError('feature_unavailable', 403, { feature: 'annualBilling' })),
    ).toBe(false);
  });
});

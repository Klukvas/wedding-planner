import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@wp/config/locales';
import { PLAN_SEED } from '@wp/config/plans';
import type { PricingDto } from '@wp/core/contracts/billing';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { readFileSync } from 'node:fs';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import StudiosPage from '../src/app/[locale]/studios/page.js';
import BillingPage from '../src/app/app/w/[id]/billing/page.js';
import WeddingLayout from '../src/app/app/w/[id]/layout.js';
import { JoinScreen } from '../src/components/access/join/join-screen.js';
import { RegisterForm } from '../src/components/auth/register-form.js';
import { registrationOpen } from '../src/components/auth/registration-sales.js';
import { CoupleBilling } from '../src/components/billing/couple-billing.js';
import { PlanLinkProvider, UpgradeLink } from '../src/components/billing/plan-link.js';
import { SalesNoticeProvider } from '../src/components/billing/sales-notice.js';
import { StudioBilling } from '../src/components/billing/studio-billing.js';
import { StudioPlanLink } from '../src/components/billing/studio-plan-link.js';
import { PricingTeaser } from '../src/components/landing/home.js';
import { publicMetadata } from '../src/components/landing/metadata.js';
import { PlanTable } from '../src/components/landing/plan-table.js';
import { questions } from '../src/components/landing/questions.js';
import { plan, priceLabel } from '../src/components/landing/site.js';
import { soldPlans } from '../src/components/landing/sold.js';
import { loadMessages } from '../src/i18n/messages.js';
import en from '../../../messages/en/landing.json';
import pl from '../../../messages/pl/landing.json';
import uk from '../../../messages/uk/landing.json';

const messages = { uk, pl, en };
const pricing = (): PricingDto => ({
  salesEnabled: true,
  currency: 'USD',
  currencies: ['USD'],
  annualBilling: false,
  plans: PLAN_SEED.map(({ key, audience, limits, features, prices }) => ({
    key,
    audience,
    limits,
    features: { ...features },
    prices: prices.filter((p) => p.interval !== 'year'),
  })),
});

let reply: PricingDto | null;
const apiGet = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/api', () => ({ apiGet }));
const wedding = vi.hoisted(() => ({
  id: 'one',
  access: { billing: { write: true } },
  role: 'couple',
  timezone: 'UTC',
  archived: false,
  plan: { key: 'couple_free' },
  brand: { source: 'product' },
  partner1Name: 'A',
  partner2Name: 'B',
  date: '2027-06-01',
}));
vi.mock('@/lib/server/session', () => ({
  requireWedding: async () => wedding,
  requireUser: async () => ({}),
}));
vi.mock('@/components/billing/plan-link', () => import('../src/components/billing/plan-link.js'));
vi.mock('@/components/access/brand-mark', () => ({ BrandMark: () => null }));
vi.mock('@/components/access/brand-theme', () => ({ BrandTheme: () => null }));
vi.mock('@/components/access/studio-view-only', () => ({ StudioViewOnly: () => null }));
vi.mock('@/components/privacy/banners', () => ({
  AccountDeletionBanner: () => null,
  WeddingPrivacyBanner: () => null,
}));
vi.mock('@/components/shell/cabinet-shell', () => ({ CabinetShell: () => null }));
vi.mock('@/components/ui/wordmark', () => ({ Wordmark: () => null }));
vi.mock('@/lib/nav', () => ({ visibleEntries: () => [], WEDDING_NAV: [] }));
vi.mock('@/lib/server/shell-user', () => ({ shellUser: () => ({}) }));
vi.mock(
  '@/components/billing/couple-billing',
  () => import('../src/components/billing/couple-billing.js'),
);
vi.mock('@/components/billing/origin', () => import('../src/components/billing/origin.js'));
vi.mock('@/components/billing/plan-rows', () => import('../src/components/billing/plan-rows.js'));
vi.mock('@/components/wedding/no-access', () => ({ NoAccess: () => null }));
vi.mock('@/i18n/client-messages', () => ({
  ClientMessages: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../src/components/landing/sample-card.js', () => ({}));
vi.mock('../src/components/landing/screen.js', () => ({}));
vi.mock('../src/components/landing/shots.js', () => ({}));
// The studio page is only called, not rendered: its own text is what the tests read.
vi.mock('@/components/landing/metadata', () => import('../src/components/landing/metadata.js'));
vi.mock('@/components/landing/page-shell', () => ({ PageShell: () => null }));
vi.mock('@/components/landing/parts', () => import('../src/components/landing/parts.js'));
vi.mock('@/components/landing/plan-table', () => ({ PlanTable: () => null }));
vi.mock('@/components/landing/questions', () => import('../src/components/landing/questions.js'));
vi.mock('@/components/landing/screen', () => ({ Screen: () => null }));
vi.mock('@/components/landing/shots', () => ({ SHOTS: { uk: {}, pl: {}, en: {} } }));
vi.mock('@/components/landing/site', () => import('../src/components/landing/site.js'));
vi.mock('@/components/botanical/olive-branch', () => ({}));
vi.mock('@/components/botanical/sprig', () => ({ Sprig: () => null }));
vi.mock('@/components/shell/use-sign-out', () => ({ useSignOut: () => vi.fn() }));
vi.mock('@/components/ui/skeleton', () => ({}));
vi.mock('../src/components/access/problem-text.js', () => ({ useProblemText: () => vi.fn() }));
vi.mock('../src/components/access/join/accept-panel.js', () => ({ AcceptPanel: () => 'accept' }));
vi.mock('../src/components/access/join/account-forms.js', () => ({
  AccountForms: () => 'sign-up',
}));
vi.mock('@/lib/server/sales', () => ({ sales: async () => soldPlans(reply) }));
vi.mock('@/templates/og/image', () => ({ OG_SIZE: { width: 1200, height: 630 } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => vi.fn() }));
vi.mock('@/components/access/problem-text', () => ({ useProblemText: () => vi.fn() }));
vi.mock('@/components/billing/checkout', () => import('../src/components/billing/checkout.js'));
vi.mock(
  '@/components/billing/sales-notice',
  () => import('../src/components/billing/sales-notice.js'),
);
vi.mock('@/lib/query/use-error-text', () => ({ useErrorText: () => vi.fn() }));
vi.mock('@/lib/api/client', () => import('../src/lib/api/client.js'));
vi.mock('@/lib/api/error', () => import('../src/lib/api/error.js'));
vi.mock('@/lib/validation', () => import('../src/lib/validation.js'));
vi.mock('@/lib/format', () => import('../src/lib/format.js'));
vi.mock('@/lib/locale-cookie', () => import('../src/lib/locale-cookie.js'));
vi.mock('@/components/ui/button', () => import('../src/components/ui/button.js'));
vi.mock('@/components/ui/checkbox', () => import('../src/components/ui/checkbox.js'));
vi.mock('@/components/ui/field', () => import('../src/components/ui/field.js'));
vi.mock('@/components/ui/input', () => import('../src/components/ui/input.js'));
vi.mock('@/components/ui/radio-group', () => import('../src/components/ui/radio-group.js'));
vi.mock('@/components/ui/until-ready', () => import('../src/components/ui/until-ready.js'));
vi.mock('@/components/ui/use-media-query', () => import('../src/components/ui/use-media-query.js'));
vi.mock('@/components/ui/inline-error', () => import('../src/components/ui/inline-error.js'));
vi.mock('@/components/ui/page-header', () => import('../src/components/ui/page-header.js'));
vi.mock('@/components/ui/segmented', () => import('../src/components/ui/segmented.js'));
vi.mock('@/components/ui/badge', () => import('../src/components/ui/badge.js'));
vi.mock('@/components/ui/dialog', () => import('../src/components/ui/dialog.js'));
vi.mock('@/components/ui/cx', () => import('../src/components/ui/cx.js'));
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: (
    options: string | { locale: Locale; namespace: 'landing' | 'landing.pricing' },
  ) => {
    if (typeof options === 'string') return (key: string) => key;
    const { locale, namespace } = options;
    return createTranslator({ locale, messages: { landing: messages[locale] }, namespace });
  },
}));

it('bounds the organiser sales check even if the price request stalls', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
  vi.stubGlobal('document', { cookie: '' });
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    return Response.json({ salesEnabled: true });
  });
  try {
    await expect(registrationOpen()).rejects.toMatchObject({ name: 'AbortError' });
    expect(timeout).toHaveBeenCalledWith(5000);
  } finally {
    timeout.mockRestore();
    vi.unstubAllGlobals();
  }
});

describe('public offers', () => {
  it('uses the live prices and limits when sales are on', () => {
    const live = pricing();
    live.plans.find((p) => p.key === 'couple_full')!.prices = [
      { currency: 'USD', interval: 'once', amountMinor: 1200 },
    ];
    const result = soldPlans(live);
    expect(result).toMatchObject({ state: 'on', studioAccess: 'open', full: true, studios: true });
    expect(priceLabel('uk', 'couple_full', 'once', result.plans)).toMatch(/^12\s\$$/);
  });

  it('ignores even populated prices when sales are off and keeps the live limits', () => {
    const live = pricing();
    live.salesEnabled = false;
    const free = live.plans.find((p) => p.key === 'couple_free')!;
    free.limits = { ...free.limits, maxTables: 7 };
    const result = soldPlans(live);
    expect(result).toMatchObject({
      state: 'off',
      studioAccess: 'closed',
      full: false,
      studios: false,
    });
    expect(result.plans.flatMap((p) => p.prices)).toEqual([]);
    expect(plan('couple_free', result.plans).limits.maxTables).toBe(7);
  });

  it('keeps only plan details when the API is down', () => {
    const result = soldPlans(null);
    expect(result).toMatchObject({ state: 'down', studioAccess: 'unknown', salesEnabled: false });
    expect(result.plans.flatMap((p) => p.prices)).toEqual([]);
    expect(plan('couple_free', result.plans).limits.maxTables).toBe(5);
    expect(plan('couple_free', result.plans).features.pdfExport).toBe(false);
  });

  it.each(['missing', 'missing prices', 'empty'])('isolates a single %s offer', (kind) => {
    const live = pricing();
    const full = live.plans.find((p) => p.key === 'couple_full')!;
    if (kind === 'missing') live.plans = live.plans.filter((p) => p.key !== 'couple_full');
    else if (kind === 'missing prices') Reflect.deleteProperty(full, 'prices');
    else full.prices = [];
    const result = soldPlans(live);
    expect(result).toMatchObject({
      state: 'partial',
      salesEnabled: true,
      full: false,
      studios: true,
    });
    expect(priceLabel('en', 'couple_full', 'once', result.plans)).toBeNull();
    expect(priceLabel('en', 'studio_start', 'month', result.plans)).toContain('$');
    expect(plan('couple_full', result.plans).features.pdfExport).toBe(true);
  });
});

describe.each(LOCALES)('public pages in %s', (locale) => {
  const words = messages[locale];
  const table = async (audience: 'studio' | 'couple') =>
    renderToStaticMarkup(await PlanTable({ locale, audience }));

  it('explains unavailable plans without payment intervals or an invitation to buy', async () => {
    reply = { ...pricing(), salesEnabled: false };
    const couple = await table('couple');
    const studio = await table('studio');
    expect(couple).toContain(words.pricing.free0);
    expect(couple).toContain(words.pricing.notForSale);
    expect(couple).not.toContain('>' + words.pricing.once + '<');
    expect(studio).toContain(words.pricing.notForSale);
    expect(studio).not.toContain('>' + words.pricing.monthly + '<');
    expect(studio).not.toContain('$');
    const faq = await questions(locale, ['pay', 'planner']);
    expect(faq.map((item) => item.a)).toEqual([words.pricing.closed, words.faq.plannerClosed]);
    for (const [page, description] of [
      ['pricing', words.pricing.closed],
      ['studios', words.studios.closed],
    ] as const) {
      expect(await publicMetadata(locale, page)).toMatchObject({
        description,
        openGraph: { description },
      });
    }
  });

  it('never shows “from” without the studio price', async () => {
    reply = pricing();
    reply.plans = reply.plans.filter((offer) => offer.key !== 'studio_start');
    const html = renderToStaticMarkup(await PricingTeaser({ locale }));
    expect(html).toContain(words.pricing.noPrice);
    expect(html).not.toContain(words.pricing.from.replace('{price}', '').trim() + '</dd>');
  });

  it('does not quote seed prices during an outage', async () => {
    reply = null;
    const html = (await table('couple')) + (await table('studio'));
    expect(html).toContain(words.pricing.noPrice);
    expect(html).not.toMatch(/[$₴]|zł/);
  });

  it('lines up the plan names whatever stands under each of them', async () => {
    for (const salesEnabled of [true, false]) {
      reply = { ...pricing(), salesEnabled };
      for (const html of [await table('couple'), await table('studio')]) {
        expect(html).toMatch(/<thead[^>]*><tr[^>]*\balign-top\b/);
        expect(html).not.toContain('align-bottom');
      }
    }
  });

  it('says once on the studio page why studios cannot sign up yet', async () => {
    const studios = async () => {
      const tree = await StudiosPage({ params: Promise.resolve({ locale }) });
      return textOf(tree).join('\n');
    };
    reply = { ...pricing(), salesEnabled: false };
    const closed = await studios();
    expect(closed.split(words.studios.closed)).toHaveLength(2);
    expect(closed).not.toContain(words.studios.end);
    reply = pricing();
    const open = await studios();
    expect(open).toContain(words.studios.end);
    expect(open).not.toContain(words.studios.closed);
    expect(open).not.toContain(words.studios.unknown);
  });

  it('keeps the existing answers and descriptions when sales are on', async () => {
    reply = pricing();
    expect((await questions(locale, ['pay', 'planner'])).map((item) => item.a)).toEqual([
      words.faq.items.pay.a,
      words.faq.items.planner.a,
    ]);
    expect(await publicMetadata(locale, 'pricing')).toMatchObject({
      description: words.meta.pricingDescription,
    });
    expect(await table('studio')).toContain(words.pricing.monthly);
  });
});

describe.each(LOCALES)('sales-off screens in %s', (locale) => {
  const render = async (children: ReactNode, client = new QueryClient()) => {
    const messages = await loadMessages(locale);
    return renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale,
        messages,
        timeZone: 'UTC',
        children: createElement(QueryClientProvider, { client }, children),
      }),
    );
  };

  it('explains organiser registration before showing any account form', async () => {
    const form = (initialRole: 'couple' | 'organiser', availability: 'open' | 'closed') =>
      render(
        createElement(RegisterForm, { initialRole, availability, documents: { enabled: false } }),
      );
    const direct = await form('organiser', 'closed');
    const { default: auth } = await import(`../../../messages/${locale}/auth.json`);
    expect(direct).not.toContain('<form');
    // Under the "Studio registration" heading, not a sentence that starts with it again.
    expect(direct).toContain(auth.register.closedLead);
    expect(direct).not.toContain(auth.register.closed);
    expect(direct).toMatch(/<h1[^>]*tabindex="-1"/i);
    expect(direct).not.toMatch(/autofocus/i);
    expect(direct).toContain('href="/register?role=couple"');
    const couple = await form('couple', 'closed');
    expect(couple).toContain('<form');
    expect(couple).not.toContain('value="organiser"');
    expect(await form('organiser', 'open')).toContain('name="studio"');
  });

  it('blocks only studio links before sign-up and acceptance', async () => {
    const client = new QueryClient();
    const account = { email: 'a@example.com', name: 'A', verified: true, studios: [] };
    const screen = (signedIn: boolean) =>
      render(
        createElement(JoinScreen, {
          token: 'test',
          account: signedIn ? account : null,
          linkState: 'closed',
          documents: { enabled: false },
        }),
        client,
      );
    for (const kind of ['studio_link', 'studio_member', 'couple', 'helper']) {
      client.setQueryData(['invite', 'test'], {
        kind,
        email: 'a***@example.com',
        inviterName: 'A',
        couple: 'A & B',
        studioName: 'Studio',
        sections: [],
        expiresAt: '2027-01-01T10:00:00Z',
      });
      const signedOut = await screen(false);
      expect(signedOut.includes('sign-up')).toBe(kind !== 'studio_link');
      if (kind === 'studio_link') {
        expect(signedOut).toMatch(/role="status"[^>]*tabindex="-1"/i);
        expect(signedOut).not.toMatch(/autofocus/i);
      }
      expect((await screen(true)).includes('>accept')).toBe(kind !== 'studio_link');
    }
  });

  it('replaces both kinds of upgrade link with an explanation', async () => {
    for (const children of [
      createElement(UpgradeLink, { from: 'budget' }),
      createElement(UpgradeLink, { from: 'timeline' }),
      createElement(StudioPlanLink, { from: 'team' }),
    ]) {
      const html = await render(
        createElement(SalesNoticeProvider, { message: 'closed', children }),
      );
      expect(html).toContain('closed');
      expect(html).not.toContain('href=');
    }
  });

  it('keeps payment confirmation when the public price request fails', async () => {
    reply = null;
    apiGet.mockResolvedValueOnce({
      salesEnabled: true,
      currency: 'USD',
      heldPayment: null,
      plan: { key: 'couple_free', source: 'free' },
      prices: [],
      purchasable: true,
      payments: [
        {
          requestId: 'pending',
          status: 'pending',
          planKey: 'couple_full',
          currency: 'USD',
          amountMinor: 3900,
          createdAt: '2026-01-01T10:00:00Z',
        },
      ],
    });
    const page = await BillingPage({
      params: Promise.resolve({ id: 'one' }),
      searchParams: Promise.resolve({ checkout: 'pending' }),
    });
    const html = await render(page);
    const { default: billing } = await import(`../../../messages/${locale}/billing.json`);
    expect(html).toContain(billing.return.waiting);
    expect(html).not.toContain(billing.sales.full);
  });

  it('keeps the plan and the way back without showing checkout or subscription controls', async () => {
    const shared = { checkoutId: 'old', supportEmail: 'support@example.com', timeZone: 'UTC' };
    const common = { salesEnabled: false, currency: 'USD', heldPayment: null } as const;
    const couple = await render(
      createElement(CoupleBilling, {
        ...shared,
        weddingId: 'one',
        role: 'couple',
        from: 'print',
        rows: [],
        canPay: true,
        archived: false,
        initial: {
          ...common,
          payments: [],
          plan: { key: 'couple_free', source: 'free' },
          prices: [{ currency: 'USD', interval: 'once', amountMinor: 3900 }],
          purchasable: true,
          unavailableReason: 'sales_disabled',
        },
      }),
    );
    const studio = await render(
      createElement(StudioBilling, {
        ...shared,
        studioId: 'two',
        owner: true,
        brandingOn: false,
        from: 'team',
        initial: {
          ...common,
          payments: [],
          subscription: null,
          subscriptions: [],
          portalAvailable: true,
          plans: pricing().plans.filter((p) => p.audience === 'studio'),
          annualBilling: true,
          usage: { members: 1, activeWeddings: 0 },
        },
      }),
    );
    expect(couple).toContain('href="/app/w/one/print"');
    expect(studio).toContain('href="/studio/team"');
    for (const html of [couple, studio]) {
      // A refused payment moves the focus here, so the notice must be able to take it.
      expect(html).toMatch(/role="status"[^>]*tabindex="-1"/i);
      expect(html).not.toMatch(/autofocus/i);
      expect(html).not.toMatch(/<button|role="dialog"|\$/);
      expect(html).toContain('payments-title');
    }
  });
});

/** Every string in a tree a page returned, children and props alike, without rendering it. */
function textOf(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(textOf);
  if (!isValidElement(node)) return [];
  return Object.values(node.props as Record<string, unknown>).flatMap(textOf);
}

/** The element of the given component in a tree the layout returned, not rendered. */
function findElement(node: ReactNode, type: unknown): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  return findElement((node.props as { children?: ReactNode }).children, type);
}

describe('the wedding layout when sales close while a page is open', () => {
  const provider = async () => {
    const tree = await WeddingLayout({
      children: 'page',
      params: Promise.resolve({ id: 'one' }),
    });
    const found = findElement(tree, PlanLinkProvider);
    return found?.props as { weddingId: string | null; children: ReactNode } | undefined;
  };

  it('keeps the page under the same provider, so it is not rebuilt and keeps its focus', async () => {
    const live = pricing();
    live.plans.find((p) => p.key === 'couple_full')!.prices = [
      { currency: 'USD', interval: 'once', amountMinor: 3900 },
    ];
    reply = live;
    expect(await provider()).toMatchObject({ weddingId: 'one', children: 'page' });
    reply = { ...pricing(), salesEnabled: false };
    expect(await provider()).toMatchObject({ weddingId: null, children: 'page' });
  });

  it('offers no plan link once nothing can be bought', async () => {
    const html = renderToStaticMarkup(
      createElement(PlanLinkProvider, {
        weddingId: null,
        label: 'upgrade',
        children: createElement(UpgradeLink, { from: 'budget' }),
      }),
    );
    expect(html).toBe('');
  });
});

it('gives the auto-seat upsell its reason when sales are off', () => {
  const source = readFileSync(
    new URL('../src/components/seating/editor.tsx', import.meta.url),
    'utf8',
  );
  const upsell = source.slice(source.indexOf("id: 'upsell'"), source.indexOf("id: 'upsell'") + 200);
  expect(upsell).toMatch(
    /\[t\('autoseat\.upsell'\), salesNotice\]\s*\.filter\(Boolean\)\s*\.join\(' '\)/,
  );
});

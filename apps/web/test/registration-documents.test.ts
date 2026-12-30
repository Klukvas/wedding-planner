import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@wp/config/locales';
import type { LegalDocumentsDto } from '@wp/core/contracts/legal-documents';
import { INVITE_KINDS, type InvitePreviewDto } from '@wp/core/contracts/team';
import { NextIntlClientProvider } from 'next-intl';
import { createElement, useState, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RegisterPage from '../src/app/(auth)/register/page.js';
import JoinPage from '../src/app/join/[token]/page.js';
import { AccountForms } from '../src/components/access/join/account-forms.js';
import { RegisterForm } from '../src/components/auth/register-form.js';
import {
  RegistrationDocuments,
  useRegistrationDocuments,
} from '../src/components/auth/registration-documents.js';
import { loadMessages } from '../src/i18n/messages.js';
import { ApiError } from '../src/lib/api/error.js';
import { legalDocuments } from '../src/lib/server/legal-documents.js';

const { api, apiRequest, refresh } = vi.hoisted(() => ({
  api: vi.fn(),
  apiRequest: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getLocale: async () => 'pl' }));
vi.mock('@/lib/server/session', () => ({ currentUser: async () => null }));
vi.mock('@/lib/server/sales', () => ({ sales: async () => ({ studioAccess: 'open' }) }));
vi.mock('@/lib/server/legal-documents', () => import('../src/lib/server/legal-documents.js'));
vi.mock('@/components/auth/register-form', () => import('../src/components/auth/register-form.js'));
vi.mock(
  '@/components/access/join/join-screen',
  () => import('../src/components/access/join/join-screen.js'),
);
vi.mock('@/components/botanical/sprig', () => ({ Sprig: () => null }));
vi.mock('@/components/shell/language-row', () => ({ LanguageRow: () => null }));
vi.mock('@/components/shell/use-sign-out', () => ({ useSignOut: () => vi.fn() }));
vi.mock('@/components/ui/wordmark', () => ({ Wordmark: () => null }));
vi.mock('@/components/ui/skeleton', () => ({}));
vi.mock('@/lib/format', () => import('../src/lib/format.js'));
vi.mock('@/lib/api/error', () => import('../src/lib/api/error.js'));
vi.mock('../src/components/access/problem-text.js', () => ({ useProblemText: () => vi.fn() }));
vi.mock('../src/components/access/join/accept-panel.js', () => ({ AcceptPanel: () => null }));
vi.mock('@/i18n/client-messages', () => ({
  ClientMessages: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/lib/query/providers', () => ({
  AppProviders: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../src/lib/server/api.js', () => ({ apiRequest }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
// The server renderer cannot start a browser navigation.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useTransition: () => [false, (run: () => void) => run()],
}));
vi.mock('@/lib/api/client', async () => ({ api, ...(await import('../src/lib/api/error.js')) }));
vi.mock('@/lib/locale-cookie', () => ({ setLocaleCookie: vi.fn() }));
vi.mock('@/lib/query/use-error-text', () => ({ useErrorText: () => vi.fn() }));
vi.mock('@/lib/validation', () => import('../src/lib/validation.js'));
vi.mock('@/components/billing/checkout', () => import('../src/components/billing/checkout.js'));
vi.mock(
  '@/components/billing/sales-notice',
  () => import('../src/components/billing/sales-notice.js'),
);
vi.mock(
  '@/components/auth/registration-documents',
  () => import('../src/components/auth/registration-documents.js'),
);
vi.mock(
  '@/components/auth/registration-sales',
  () => import('../src/components/auth/registration-sales.js'),
);
vi.mock('@/components/auth/use-auth-form', () => import('../src/components/auth/use-auth-form.js'));
vi.mock('@/components/ui/button', () => import('../src/components/ui/button.js'));
vi.mock('@/components/ui/checkbox', () => import('../src/components/ui/checkbox.js'));
vi.mock('@/components/ui/field', () => import('../src/components/ui/field.js'));
vi.mock('@/components/ui/inline-error', () => import('../src/components/ui/inline-error.js'));
vi.mock('@/components/ui/input', () => import('../src/components/ui/input.js'));
vi.mock('@/components/ui/radio-group', () => import('../src/components/ui/radio-group.js'));
vi.mock('@/components/ui/until-ready', () => import('../src/components/ui/until-ready.js'));
vi.mock('@/components/ui/use-media-query', () => import('../src/components/ui/use-media-query.js'));

const edition = (locale: Locale) => ({
  termsUrl: `https://docs.test/${locale}/terms`,
  termsVersion: `terms-${locale}`,
  privacyUrl: `https://docs.test/${locale}/privacy`,
  privacyVersion: `privacy-${locale}`,
});
const enabled = {
  enabled: true,
  documents: { uk: edition('uk'), pl: edition('pl'), en: edition('en') },
} satisfies LegalDocumentsDto;
const off = { enabled: false } as const;

beforeEach(() => {
  vi.resetAllMocks();
});

it('distinguishes a disabled feature from a failed or malformed answer', async () => {
  for (const reply of [enabled, off]) {
    apiRequest.mockResolvedValueOnce(Response.json(reply));
    expect(await legalDocuments()).toEqual(reply);
    expect(apiRequest).toHaveBeenCalledWith('/auth/documents', { signal: expect.any(AbortSignal) });
  }
  apiRequest.mockRejectedValueOnce(new Error('timeout'));
  expect(await legalDocuments()).toBeNull();
  apiRequest.mockResolvedValueOnce(Response.json(off, { status: 503 }));
  expect(await legalDocuments()).toBeNull();
  apiRequest.mockResolvedValueOnce(
    Response.json({ enabled: true, documents: { en: edition('en') } }),
  );
  expect(await legalDocuments()).toBeNull();
});

async function render(locale: Locale, children: ReactNode) {
  const messages = await loadMessages(locale);
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale,
      messages,
      timeZone: 'UTC',
      children,
    }),
  );
}

function expectPageDocuments(html: string) {
  const form = html.match(/<form[\s\S]*?<\/form>/)?.[0];
  expect(form).toContain(`href="${edition('pl').termsUrl}"`);
  expect(form).toContain(`href="${edition('pl').privacyUrl}"`);
  expect(form?.match(/<input [^>]*name="terms"[^>]*>/)?.[0]).toContain('required=""');
}

it.each(['couple', 'organiser'])(
  'passes the documents from the register page to the %s form',
  async (role) => {
    apiRequest.mockResolvedValueOnce(Response.json(enabled));
    const page = await RegisterPage({ searchParams: Promise.resolve({ role }) });
    const html = await render('pl', page);
    expectPageDocuments(html);
    expect(html.includes('name="venue"')).toBe(role === 'organiser');
  },
);

it.each(INVITE_KINDS)(
  'passes the documents from the join page to the %s sign-up form',
  async (kind) => {
    apiRequest.mockResolvedValueOnce(Response.json(enabled));
    const token = 'invitation';
    const client = new QueryClient();
    client.setQueryData(['invite', token], {
      kind,
      email: 'a***@example.test',
      inviterName: 'A',
      couple: 'A & B',
      studioName: 'Studio',
      sections: [],
      expiresAt: '2027-01-01T10:00:00Z',
    } satisfies InvitePreviewDto);
    const page = await JoinPage({ params: Promise.resolve({ token }) });
    const html = await render('pl', createElement(QueryClientProvider, { client }, page));
    expectPageDocuments(html);
  },
);

describe.each(LOCALES)('registration in %s', (locale) => {
  it.each(['couple', 'organiser', 'invitation'] as const)(
    'shows separate links and an unticked required field for %s',
    async (role) => {
      const form = (documents: LegalDocumentsDto | null) =>
        render(
          locale,
          role === 'invitation'
            ? createElement(AccountForms, { documents })
            : createElement(RegisterForm, { initialRole: role, availability: 'open', documents }),
        );
      const html = await form(enabled);
      const messages = await loadMessages(locale);
      const { register } = messages.auth as { register: Record<string, string> };
      expect(html).toContain(register.acceptTerms);
      const { termsUrl, privacyUrl } = edition(locale);
      const links = html.match(/<a [^>]*https:\/\/docs\.test[^>]*>/g);
      expect(links).toHaveLength(2);
      for (const [index, url] of [termsUrl, privacyUrl].entries()) {
        const link = links![index]!;
        expect(link).toContain(`href="${url}"`);
        expect(link).toContain('target="_blank"');
        expect(link).toContain('rel="noopener noreferrer"');
        expect(link).toMatch(/referrerpolicy="no-referrer"/i);
      }
      const label = html.match(/<label [^>]*>(?:(?!<\/label>).)*name="terms".*?<\/label>/)?.[0];
      expect(label).not.toContain('<a ');
      const checkbox = label?.match(/<input [^>]+>/)?.[0];
      expect(checkbox).toContain('type="checkbox"');
      expect(checkbox).toContain('required=""');
      expect(checkbox).not.toContain('checked=');
      expect(html.indexOf('name="password"')).toBeLessThan(html.indexOf(termsUrl));
      expect(html.indexOf('name="terms"')).toBeLessThan(html.indexOf('type="submit"'));

      const disabled = await form(off);
      expect(disabled).not.toMatch(/docs\.test|name="terms"|role="alert"/);
      const unavailable = await form(null);
      expect(unavailable).toContain(register.documentsUnavailable);
      expect(unavailable).toContain((messages.common as { retry: string }).retry);
      expect(unavailable).toContain('role="alert"');
      expect(unavailable).not.toContain('name="terms"');
    },
  );
});

// Drive the hook through successive renders without a browser or a live account.
function registration(
  documents: LegalDocumentsDto | null,
  tick = false,
  next?: { documents: LegalDocumentsDto; locale: Locale },
) {
  let state!: ReturnType<typeof useRegistrationDocuments>;
  function Probe() {
    const [first, setFirst] = useState(true);
    const view = first || !next ? { documents, locale: 'pl' as const } : next;
    state = useRegistrationDocuments(view.documents, view.locale);
    if (first && tick) {
      state.toggle(true);
      setFirst(false);
    }
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return state;
}

it('omits the whole block and acceptance only for an explicit off answer', async () => {
  const data = new FormData();
  const state = registration(off);
  expect(await render('pl', createElement(RegistrationDocuments, { state, busy: false }))).toBe('');
  const failed = registration(null);
  expect(failed.blocked).toBe(true);
  expect(await failed.register(data)).toBe(false);
  failed.refresh();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(await registration(enabled).register(data)).toBe(false);
  expect(api).not.toHaveBeenCalled();
  expect(await state.register(data)).toBe(true);
  expect(api.mock.calls[0]![1].body).not.toHaveProperty('acceptance');
});

it('requires a fresh tick for a new locale or either new version', async () => {
  const data = new FormData();
  data.set('terms', 'on');
  const updated = (change: Partial<ReturnType<typeof edition>>) => ({
    ...enabled,
    documents: { ...enabled.documents, pl: { ...edition('pl'), ...change } },
  });
  const { termsVersion, privacyVersion } = enabled.documents.uk;
  const sameVersions = updated({ termsVersion, privacyVersion });
  for (const state of [
    registration(enabled),
    registration(enabled, true, { documents: enabled, locale: 'uk' }),
    registration(sameVersions, true, { documents: sameVersions, locale: 'uk' }),
    registration(enabled, true, { documents: updated({ termsVersion: 'new' }), locale: 'pl' }),
    registration(enabled, true, { documents: updated({ privacyVersion: 'new' }), locale: 'pl' }),
  ]) {
    expect(state.checked).toBe(false);
    expect(state.check(data)).toBe('termsRequired');
    expect(await state.register(data)).toBe(false);
  }
  expect(api).not.toHaveBeenCalled();
  const accepted = registration(enabled, true);
  expect(accepted.check(new FormData())).toBe('termsRequired');
  expect(await accepted.register(data)).toBe(true);
  expect(api).toHaveBeenCalledExactlyOnceWith('/auth/register', {
    method: 'POST',
    body: expect.objectContaining({
      locale: 'pl',
      acceptance: { locale: 'pl', termsVersion: 'terms-pl', privacyVersion: 'privacy-pl' },
    }),
  });
});

it('refreshes without resubmitting when a tab opened without documents gets terms_required', async () => {
  api.mockRejectedValueOnce(new ApiError('terms_required', 400));
  expect(await registration(off).register(new FormData())).toBe(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledTimes(1);
});

it('requires a fresh tick after documents_changed even when the same versions return', async () => {
  const data = new FormData();
  data.set('terms', 'on');
  const reloaded = structuredClone(enabled);
  // Throw during render so the server renderer can apply the hook's updates on the same mount.
  api.mockImplementationOnce(() => {
    throw new ApiError('documents_changed', 409);
  });
  let refused!: Promise<boolean>;
  let unticked!: Promise<boolean>;
  let retry!: ReturnType<typeof useRegistrationDocuments>;
  function Probe() {
    const [step, setStep] = useState('initial');
    const state = useRegistrationDocuments(
      step === 'initial' || step === 'submit' ? enabled : reloaded,
      'pl',
    );
    if (step === 'initial') {
      state.toggle(true);
      setStep('submit');
    } else if (step === 'submit') {
      refused = state.register(data);
      setStep('refreshed');
    } else if (step === 'refreshed') {
      expect(state.notice).toBe('documents_changed');
      expect(state.checked).toBe(false);
      expect(state.check(data)).toBe('termsRequired');
      unticked = state.register(data);
      state.toggle(true);
      setStep('retry');
    } else {
      retry = state;
    }
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  expect(await refused).toBe(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(await unticked).toBe(false);
  expect(api).toHaveBeenCalledTimes(1);
  expect(retry.checked).toBe(true);
  expect(await retry.register(data)).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api.mock.calls[1]).toEqual(api.mock.calls[0]);
});

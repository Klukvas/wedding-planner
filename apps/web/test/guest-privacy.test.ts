import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { LOCALES, type Locale } from '@wp/config/locales';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { TEMPLATE_KEYS, type SiteEditorDto } from '@wp/core/contracts/site';
import { createTranslator } from 'next-intl';
import { createElement, type ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import InvitationEditorPage from '../src/app/app/w/[id]/invitation/page';
import GuestPage from '../src/app/g/[publicId]/page';
import RsvpPage from '../src/app/g/[publicId]/rsvp/page';
import GuestNotFound from '../src/app/g/not-found';
import { DevicePreview, type PreviewMessages } from '../src/components/site/editor/device-preview';
import { GuestPreview } from '../src/components/site/guest-preview';
import { loadMessages } from '../src/i18n/messages';
import { ApiError } from '../src/lib/api/error';

const { apiGet, apiRequest, form, template, editorProps } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiRequest: vi.fn(),
  form: vi.fn(),
  template: vi.fn(),
  editorProps: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: () => new Map(), headers: () => new Headers() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  redirect: (url: string) => {
    throw new Error(url);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('next-intl/server', () => ({
  getLocale: () => 'en',
  getMessages: ({ locale }: { locale: Locale }) => loadMessages(locale),
  getTranslations: async (options: string | { locale: Locale; namespace: string }) => {
    const { locale, namespace } =
      typeof options === 'string' ? { locale: 'en' as const, namespace: options } : options;
    const messages = (await loadMessages(locale))[namespace];
    return createTranslator({ locale, messages: messages as Record<string, string> });
  },
}));
vi.mock('../src/lib/server/api', async () => ({
  apiRequest,
  apiGet,
  ...(await import('../src/lib/api/error')),
}));
vi.mock('@/lib/server/session', () => ({ requireWedding: () => ({ id: 'sample', access: {} }) }));
vi.mock('@/components/ui/until-ready', () => import('../src/components/ui/until-ready'));
vi.mock('@/components/site/editor/invitation-editor', () => ({ InvitationEditor: editorProps }));
vi.mock('@/lib/server/api', () => import('../src/lib/server/api'));
vi.mock('@/lib/server/legal-documents', () => import('../src/lib/server/legal-documents'));
vi.mock('@/lib/api/client', () => ({ api: vi.fn() }));
vi.mock('@/lib/format', () => import('../src/lib/format'));
vi.mock('@/lib/locale-cookie', () => ({ setLocaleCookie: vi.fn() }));
vi.mock('@/lib/locales', () => import('../src/lib/locales'));
vi.mock('@/i18n/locale', () => import('../src/i18n/locale'));
vi.mock('@/templates/names', () => import('../src/templates/names'));
vi.mock('@/lib/fit', () => import('../src/lib/fit'));
vi.mock('@/lib/fit-metrics', () => import('../src/lib/fit-metrics'));
vi.mock(
  '@/components/botanical/olive-branch',
  () => import('../src/components/botanical/olive-branch'),
);
vi.mock('@/components/site/crop', () => import('../src/components/site/crop'));
vi.mock('@/templates/registry', () => ({ getTemplate: template }));
vi.mock('@/templates/scope', () => import('../src/templates/scope'));
vi.mock('@/components/botanical/sprig', () => ({ Sprig: () => null }));
vi.mock(
  '@/components/invitation/card-data',
  () => import('../src/components/invitation/card-data'),
);
vi.mock(
  '@/components/invitation/card-model',
  () => import('../src/components/invitation/card-model'),
);
vi.mock('@/components/invitation/envelope', () => import('../src/components/invitation/envelope'));
vi.mock(
  '@/components/invitation/event-details',
  () => import('../src/components/invitation/event-details'),
);
vi.mock(
  '@/components/invitation/guest-credit',
  () => import('../src/components/invitation/guest-credit'),
);
vi.mock(
  '@/components/invitation/guest-data',
  () => import('../src/components/invitation/guest-data'),
);
vi.mock(
  '@/components/invitation/invitation-body',
  () => import('../src/components/invitation/invitation-body'),
);
vi.mock(
  '@/components/invitation/invitation-page',
  () => import('../src/components/invitation/invitation-page'),
);
vi.mock('@/components/invitation/invitation.module.css', () => ({ default: {} }));
vi.mock(
  '@/components/invitation/language-switch',
  () => import('../src/components/invitation/language-switch'),
);
vi.mock(
  '@/components/invitation/neutral-page',
  () => import('../src/components/invitation/neutral-page'),
);
vi.mock(
  '@/components/invitation/status-view',
  () => import('../src/components/invitation/status-view'),
);
vi.mock('@/components/invitation/text', () => import('../src/components/invitation/text'));
vi.mock('@/components/site/labels', () => import('../src/components/site/labels'));
vi.mock('@/components/site/sections', () => ({ SiteSections: () => 'site-sections' }));
vi.mock('@/components/rsvp/paper.module.css', () => ({ default: {} }));
vi.mock('@/components/rsvp/summary', () => import('../src/components/rsvp/summary'));
vi.mock('@/components/rsvp/rsvp-form', () => ({ RsvpForm: form }));

// The template registry imports each font family for its CSS side effects.
for (const file of readdirSync(new URL('../src/styles/fonts/', import.meta.url))) {
  vi.doMock(`@/styles/fonts/${file}`, () => ({}));
}
vi.mock('@/components/site/crop.css', () => ({}));
const { getTemplate } = await import('../src/templates/registry');

const edition = (locale: Locale) => ({
  termsVersion: 'terms-test',
  termsUrl: `https://documents.test/${locale}/terms`,
  privacyVersion: 'privacy-test',
  privacyUrl: `https://documents.test/${locale}/privacy`,
});
const documents = { uk: edition('uk'), pl: edition('pl'), en: edition('en') };
const wedding = {
  publicId: 'sample',
  partner1Name: 'Alex',
  partner2Name: 'Sam',
  date: '2099-06-01',
  timezone: 'UTC',
  defaultLocale: 'en',
  locales: LOCALES,
};
const view = {
  publicId: wedding.publicId,
  householdPublicId: 'family',
  wedding,
  answers: 'open',
  respondedAt: null,
  events: [{ id: 'e', kind: 'ceremony', date: wedding.date, startTime: '12:00', endTime: null }],
  guests: [{ id: 'guest', firstName: 'Robin', lastName: '', responses: [], hasDietary: true }],
};
const params = Promise.resolve({ publicId: wedding.publicId });
const invite = () => GuestPage({ params, searchParams: Promise.resolve({}) });
const reply = () => RsvpPage({ params });

async function render(page: ReactNode) {
  const stream = await renderToReadableStream(page);
  return new Response(stream).text();
}

const { parse } = createRequire(import.meta.url)('next/dist/compiled/node-html-parser') as {
  parse: (html: string) => Pick<Document, 'querySelector'>;
};

function expectPolicyLink(html: string, locale: Locale, label: string, inertPreview = false) {
  const links = html.match(/<a [^>]*documents\.test[^>]*>.*?<\/a>/gs);
  expect(links).toHaveLength(1);
  const link = links![0]!;
  expect(link).toContain(`href="${documents[locale].privacyUrl}"`);
  expect(link).toContain(`>${label}</a>`);
  expect(link).toContain('target="_blank"');
  expect(link).toContain('rel="noopener noreferrer"');
  expect(link).toMatch(/referrerpolicy="no-referrer"/i);
  expect(link).not.toMatch(/tabindex="-1"|aria-hidden="true"/i);
  const anchor = parse(html).querySelector(`a[href="${documents[locale].privacyUrl}"]`)!;
  if (inertPreview) expect(anchor.closest('[inert]')).toBeTruthy();
  else expect(anchor.closest('[inert], [aria-hidden], [hidden]')).toBeNull();
}

beforeEach(() => {
  vi.resetAllMocks();
  apiGet.mockResolvedValue(view);
  apiRequest.mockImplementation(async () => Response.json({ enabled: true, documents }));
  template.mockImplementation(getTemplate);
  form.mockReturnValue('reply-form');
});

const possibleSources = {
  uk: /Пара, команда студії.*могли внести або імпортувати ваші дані/,
  pl: /Para młoda, zespół studia.*mogły wprowadzić lub zaimportować Wasze dane/,
  en: /Your details may have been entered or imported by the couple, the studio team/,
};

describe.each(LOCALES)('guest notice in %s', (locale) => {
  it('agrees with the letter and links only to the selected policy', async () => {
    apiGet.mockResolvedValue({ ...view, locale });
    const all = await loadMessages(locale);
    const { source, policy } = (all.mail as { guestPrivacy: { source: string; policy: string } })
      .guestPrivacy;
    expect(source).toMatch(possibleSources[locale]);
    for (const page of [invite, reply]) {
      const html = await render(await page());
      if (page === reply) expect(html).toContain('reply-form');
      expect(html.split(source)).toHaveLength(2);
      expectPolicyLink(html, locale, policy);
    }
  });

  it('keeps the notice and policy when the reply form changes to the thank-you screen', async () => {
    apiGet.mockResolvedValue({ ...view, locale, respondedAt: '2030-01-01' });
    const all = await loadMessages(locale);
    const { guestDataSource, privacyPolicy } = all.invitation as typeof words;
    const { thanks } = all.rsvp as { thanks: { title: string } };
    for (const content of [createElement('form'), thanks.title]) {
      form.mockReturnValueOnce(content);
      const html = await render(await reply());
      expect(html).toContain(await render(content));
      expect(html.split(guestDataSource)).toHaveLength(2);
      expectPolicyLink(html, locale, privacyPolicy);
    }
  });
});

const words = (await loadMessages('en')).invitation as {
  guestDataSource: string;
  privacyPolicy: string;
  reply: { closedTitle: string };
};
const source = words.guestDataSource;
const policy = words.privacyPolicy;

it.each(TEMPLATE_KEYS)(
  'places the notice after open, answered and closed replies in %s',
  async (key) => {
    template.mockReturnValue(getTemplate(key));
    const states: Partial<Pick<GuestViewDto, 'respondedAt' | 'answers'>>[] = [
      {},
      { respondedAt: '2030-01-01' },
      { answers: 'contact_couple' },
    ];
    for (const state of states) {
      apiGet.mockResolvedValue({ ...view, ...state });
      const html = await render(await invite());
      expect(html).toContain(`data-template="${key}"`);
      expect(html).toContain('id="reply-title"');
      if (state.answers === 'contact_couple') {
        expect(html).toContain(words.reply.closedTitle);
      }
      expect(html.split(source)).toHaveLength(2);
      expectPolicyLink(html, 'en', policy);
      expect(html).toContain('/g/sample/rsvp');
      expect(html.indexOf(source)).toBeGreaterThan(html.indexOf('/g/sample/rsvp'));
      expect(html.indexOf(source)).toBeLessThan(html.indexOf('data-part="signature"'));
    }
  },
);

it('keeps the notice on both archived pages with a guest session', async () => {
  apiGet.mockResolvedValue({ ...view, wedding: { ...wedding, date: '2000-06-01' } });
  for (const page of [invite, reply]) {
    const html = await render(await page());
    expect(html).toContain(source);
    expectPolicyLink(html, 'en', policy);
    expect(html).not.toContain('reply-form');
    expect(html).not.toContain('id="reply-title"');
  }
});

it('omits only the policy when disabled, unavailable or malformed', async () => {
  for (const page of [invite, reply]) {
    apiRequest
      .mockResolvedValueOnce(Response.json({ enabled: false }))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(
        Response.json({
          enabled: true,
          documents: {
            ...documents,
            en: { ...documents.en, privacyUrl: 'https://documents.test/privacy?token=private' },
          },
        }),
      );
    for (let i = 0; i < 3; i++) {
      const html = await render(await page());
      expect(html).toContain(page === reply ? 'reply-form' : '/g/sample/rsvp');
      expect(html).toContain(source);
      expect(html).not.toContain(policy);
      expect(html).not.toContain('documents.test');
    }
  }
});

it('does not load or show a notice on anonymous, revoked or missing invitations', async () => {
  apiGet.mockRejectedValueOnce(new ApiError('unauthenticated', 401)).mockResolvedValueOnce(wedding);
  const anonymous = await render(await invite());
  apiGet.mockRejectedValueOnce(new ApiError('unauthenticated', 401));
  await expect(reply()).rejects.toThrow('/g/sample');
  apiGet
    .mockRejectedValueOnce(new ApiError('unauthenticated', 401))
    .mockRejectedValueOnce(new ApiError('not_found', 404));
  await expect(invite()).rejects.toThrow('not found');
  apiGet.mockRejectedValue(new ApiError('link_revoked', 403));
  for (const html of [
    anonymous,
    await render(await invite()),
    await render(await reply()),
    await render(GuestNotFound()),
  ]) {
    expect(html).not.toContain(source);
    expect(html).not.toContain(policy);
    expect(html).not.toContain('documents.test');
  }
  expect(apiRequest).not.toHaveBeenCalled();
});

it('uses the preview language in the saved page and both inert device previews', async () => {
  const editor = {
    wedding,
    templateKey: 'ticket',
    events: [],
    sampleGuests: [],
    content: {},
  } as unknown as SiteEditorDto;
  apiGet.mockResolvedValue(editor);
  editorProps.mockReturnValue(null);
  await render(await InvitationEditorPage({ params: Promise.resolve({ id: 'sample' }) }));
  const { messages } = editorProps.mock.calls[0]![0] as { messages: PreviewMessages };
  for (const locale of LOCALES) {
    const { invitation } = await loadMessages(locale);
    const saved = await render(
      await GuestPreview({
        view: editor,
        locale,
        brandName: 'Test',
        base: '/preview',
        labels: { title: 'Test', back: 'Back', language: 'Language' },
      }),
    );
    const { guestDataSource: text, privacyPolicy } = invitation as typeof words;
    expect(saved).toContain(text);
    expectPolicyLink(saved, locale, privacyPolicy);
    expect(saved.indexOf(text)).toBeLessThan(saved.indexOf('site-sections'));
    for (const device of ['phone', 'desktop'] as const) {
      const html = await render(
        createElement(DevicePreview, {
          view: editor,
          locale,
          device,
          messages,
          brandName: 'Test',
          envelope: 0,
          label: 'Test',
        }),
      );
      expect(html).toContain('inert=""');
      expect(html).toContain(text);
      expectPolicyLink(html, locale, privacyPolicy, true);
    }
  }
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LOCALES } from '@wp/config/locales';
import type { DietaryListDto } from '@wp/core/contracts/guests';
import type { WeddingTeamDto } from '@wp/core/contracts/team';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AccessScreen } from '../src/components/access/access-screen';
import { WeddingPrivacy } from '../src/components/privacy/wedding-privacy';
import { loadMessages } from '../src/i18n/messages';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/components/billing/sales-notice', () => ({ useStudioLinks: () => 'open' }));
vi.mock('@/components/guests/model', () => import('../src/components/guests/model'));
vi.mock(
  '@/components/settings/account/block',
  () => import('../src/components/settings/account/block'),
);
vi.mock('@/components/ui/skeleton', () => import('../src/components/ui/skeleton'));
vi.mock('@/lib/query/day-plan', () => ({}));
vi.mock('@/lib/query/use-error-text', () => ({ useErrorText: () => vi.fn() }));
vi.mock('../src/components/privacy/delete-dialog', () => ({}));
vi.mock('@/components/ui/badge', () => import('../src/components/ui/badge'));
vi.mock('@/components/ui/button', () => import('../src/components/ui/button'));
vi.mock('@/components/ui/dialog', () => ({}));
vi.mock('@/components/ui/field', () => import('../src/components/ui/field'));
vi.mock('@/components/ui/inline-error', () => import('../src/components/ui/inline-error'));
vi.mock('@/components/ui/input', () => import('../src/components/ui/input'));
vi.mock('@/components/ui/toast', () => ({ useToast: () => vi.fn() }));
vi.mock('@/lib/api/client', () => ({ api: vi.fn() }));
vi.mock('@/lib/api/error', () => import('../src/lib/api/error'));
vi.mock('@/lib/format', () => import('../src/lib/format'));
vi.mock('@/lib/validation', () => import('../src/lib/validation'));
vi.mock('../src/components/access/problem-text', () => ({ useProblemText: () => vi.fn() }));
vi.mock('../src/components/access/helper-row', () => ({}));
vi.mock('../src/components/access/leave-button', () => ({}));
vi.mock('../src/components/access/section-checks', () => ({}));
vi.mock('../src/components/access/unlink-studio', () => ({}));

const team: WeddingTeamDto = {
  members: [
    {
      id: 'partner',
      role: 'couple',
      email: 'alex@example.test',
      name: 'Alex',
      sections: [],
      you: true,
      editable: false,
    },
  ],
  invites: [],
  studio: null,
  unlinkHeldUntil: null,
  can: {
    inviteCouple: true,
    inviteHelper: false,
    inviteStudio: true,
    unlinkStudio: false,
    remove: false,
    leave: false,
  },
};

const disclosure = {
  uk: /команда студії бачитиме.*дієти й алергії/,
  pl: /zespół studia zobaczy.*dietach i alergiach/,
  en: /studio joins, its team can see.*dietary and allergy information/,
};

const history = {
  uk: ['Згоду надано за посиланням із запрошення родини', 'Згоду підтверджено в кабінеті'],
  pl: ['Zgodę wyrażono przez link z rodzinnego zaproszenia', 'Zgodę potwierdzono w panelu'],
  en: [
    'Consent given through the family’s invitation link on',
    'Consent confirmed in the dashboard on',
  ],
};

const january = { uk: 'січня', pl: 'stycznia', en: 'January' };

it.each(LOCALES)(
  'consent history names the channel and keeps only the day and month together in %s',
  async (locale) => {
    const client = new QueryClient();
    const notes = (['guest', 'couple'] as const).map((consentSource, index) => ({
      guestId: String(index),
      guestName: `Guest ${index}`,
      text: 'Test',
      consentSource,
      consentAt: `2030-01-0${index + 1}T12:00:00Z`,
    }));
    client.setQueryData<DietaryListDto>(['privacy', 'sample', 'consents'], { notes });
    const screen = createElement(WeddingPrivacy, {
      weddingId: 'sample',
      initial: {
        deletion: null,
        retention: { date: '2030-07-01', noticeSentAt: null, purgedAt: null },
      },
      timeZone: 'UTC',
      dietary: true,
      canDelete: false,
    });
    const html = renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale,
        messages: await loadMessages(locale),
        timeZone: 'UTC',
        children: createElement(QueryClientProvider, { client }, screen),
      }),
    );
    const rows = html.match(/<li\b[^>]*>.*?<\/li>/gs);
    expect(rows?.map((row) => row.replace(/<[^>]+>/g, ''))).toEqual(
      notes.map(
        (note, index) =>
          `${note.guestName}${history[locale][index]} ${index + 1}\u00a0${january[locale]} 2030`,
      ),
    );
  },
);

it.each(LOCALES)(
  'describes studio access to diets before the couple invites one in %s',
  async (locale) => {
    const messages = await loadMessages(locale);
    const { organiser } = messages.access as { organiser: { emailHint: string; invite: string } };
    const screen = createElement(AccessScreen, {
      weddingId: 'sample',
      initialTeam: team,
      asStudio: false,
      archived: false,
      timezone: 'UTC',
    });
    const html = renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale,
        messages,
        timeZone: 'UTC',
        children: createElement(QueryClientProvider, { client: new QueryClient() }, screen),
      }),
    );
    const form = html
      .match(/<form\b[^>]*>.*?<\/form>/gs)
      ?.find((item) => item.includes(organiser.invite));
    const hintId = form?.match(/<input [^>]*aria-describedby="([^"]+)"/)?.[1];
    expect(hintId).toBeTruthy();
    expect(organiser.emailHint).toMatch(disclosure[locale]);
    expect(form).toContain(`<p id="${hintId}"`);
    expect(form).toContain(`>${organiser.emailHint}</p>`);
  },
);

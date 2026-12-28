import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import en from '../../../messages/en/seating.json';
import pl from '../../../messages/pl/seating.json';
import uk from '../../../messages/uk/seating.json';
import { SaveStatus, TopBar } from '../src/components/seating/top-bar.js';
import { server } from './floor-server.js';

const engine = server().editor('a').engine;
let phone = false;
let messages = en;
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => {
    if (namespace === 'seating.save') return messages.save[key as keyof typeof en.save];
    return key.startsWith('toolbar.')
      ? messages.toolbar[key.slice(8) as keyof typeof en.toolbar]
      : key;
  },
}));
vi.mock('../src/components/seating/context.js', () => ({
  useEditor: () => ({ engine, phone }),
  useUi: () => false,
  useEngine: (read: (state: typeof engine.state) => unknown) => read(engine.state),
}));
vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children, content }: { children: ReactNode; content: string }) =>
    createElement('span', { title: content }, children),
}));
vi.mock('@/components/ui/button', () => ({ Button: () => null }));
vi.mock('@/components/ui/icon-button', () => ({ IconButton: () => null }));
vi.mock('@/components/ui/menu', () => ({}));
vi.mock('@/components/ui/select', () => ({ Select: () => null }));
vi.mock('@/components/ui/spinner', () => ({ Spinner: () => null }));
vi.mock('@/components/ui/cx', () => ({ cx: () => '' }));

it.each([
  [uk, 'Назад до шаблонів залів'],
  [pl, 'Wróć do szablonów sal'],
  [en, 'Back to hall templates'],
] as const)(
  'names the back link and tooltip for each destination in both layouts (case %#)',
  (locale, halls) => {
    messages = locale;
    for (phone of [true, false]) {
      for (const [backHref, label] of [
        ['/studio/halls', halls],
        ['/app/w/1/overview', locale.toolbar.back],
      ] as const) {
        const html = renderToStaticMarkup(
          createElement(TopBar, {
            backHref,
            onBack: vi.fn(),
            title: 'Plan',
            events: [],
            eventId: '',
            onEventChange: vi.fn(),
            autoseatBusy: false,
            onHelp: vi.fn(),
            hasPlan: false,
          }),
        );
        expect(html).toContain(`href="${backHref}"`);
        expect(html).toContain(`aria-label="${label}"`);
        expect(html).toContain(`title="${label}"`);
      }
    }
  },
);

it.each([uk, pl, en])(
  'distinguishes the two sign-in states in the save status (case %#)',
  (locale) => {
    messages = locale;
    engine.store.setState({ link: 'wrong_account' });
    expect(renderToStaticMarkup(createElement(SaveStatus))).toContain(locale.save.wrongAccount);
    engine.store.setState({ link: 'signed_out' });
    expect(renderToStaticMarkup(createElement(SaveStatus))).toContain(locale.save.signedOut);
    expect(locale.save.wrongAccount).not.toBe(locale.save.signedOut);
    engine.store.setState({ link: 'ok' });
  },
);

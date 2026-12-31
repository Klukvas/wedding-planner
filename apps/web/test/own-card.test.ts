import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import uk from '../../../messages/uk/landing.json';

// The app's path alias is not set up for the test runner.
vi.mock('@/components/ui/cx', () => import('../src/components/ui/cx.js'));
vi.mock('@/components/ui/button', () => import('../src/components/ui/button.js'));
vi.mock('@/components/botanical/olive-branch', () => ({ OliveBranch: () => null }));

const { InCopy, OwnCard, OwnCardProvider } = await import('../src/components/landing/own-card.js');

const render = (copy: boolean) =>
  renderToStaticMarkup(
    createElement(
      OwnCardProvider,
      null,
      createElement(
        InCopy.Provider,
        { value: copy },
        createElement(OwnCard, { locale: 'uk', words: uk.templates.own, ratio: 0.5 }),
      ),
    ),
  );

describe('the own invitation card', () => {
  it('is a form that sends only the flags, never what was typed', () => {
    const html = render(false);
    expect(html.match(/<form/g)).toHaveLength(1);
    expect(html).toContain('action="/register"');
    expect(html).toContain('method="get"');
    const names = [...html.matchAll(/\sname="([^"]+)"/g)].map((m) => m[1]);
    expect(names.sort()).toEqual(['new', 'role']);
    // Every typed field has a label of its own.
    for (const [, id] of html.matchAll(/<input[^>]*\sid="([^"]+)"/g)) {
      expect(html).toContain(`for="${id}"`);
    }
    expect(html).toContain(uk.templates.own.title);
  });

  it('as a copy has no form, id, name, label or tab stop', () => {
    const html = render(true);
    expect(html).not.toMatch(/<form|<label|\sid=|\sname=|\sfor=/);
    expect(html.match(/<input/g)).toHaveLength(3);
    expect(html.match(/tabindex="-1"/g)).toHaveLength(4);
    expect(html.match(/readOnly=""/g)).toHaveLength(3);
  });

  it('keeps the typed names out of the accessible text twice', () => {
    expect(render(false)).toMatch(/aria-hidden="true"[^>]*>.*?Ім’я/);
  });

  it('shows a short word for an empty name, at the large step', () => {
    const preview = render(false).match(/<div aria-hidden="true"[^>]*>.*?<\/div>/)?.[0] ?? '';
    expect(preview).toContain('data-step="l"');
    expect(preview).toContain('data-fit="l"');
    expect(preview.match(new RegExp(`>${uk.templates.own.name}<`, 'g'))).toHaveLength(2);
    expect(preview).not.toContain(uk.templates.own.second);
  });
});

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contrast } from '../src/templates/theme.js';

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const sheet = read('styles/tokens.css');

/** Values of the static tokens, `--color-bg` → `#f4f0e7`. */
const TOKENS = Object.fromEntries(
  [...sheet.matchAll(/^\s*--color-([a-z-]+): (#[0-9a-f]{6});$/gm)].map((m) => [m[1], m[2]]),
) as Record<string, string>;
const token = (name: string) => {
  const value = TOKENS[name];
  if (!value) throw new Error(`no token --color-${name}`);
  return value;
};

/** Role → [token it falls back to, token the public scope sets]. */
const ROLES = {
  action: ['text', 'burgundy'],
  'action-hover': ['ink-hover', 'burgundy-light'],
  'action-active': ['ink-active', 'burgundy-dark'],
  link: ['accent', 'burgundy'],
  nav: ['text', 'burgundy'],
  focus: ['accent', 'burgundy'],
} as const;

describe('role tokens', () => {
  const scope = sheet.match(/\.palette-public \{([^}]*)\}/)?.[1] ?? '';

  it.each(Object.entries(ROLES))(
    '%s keeps today’s token outside the public scope',
    (role, [old]) => {
      expect(sheet).toContain(`--color-${role}: var(--palette-${role}, var(--color-${old}));`);
    },
  );

  it.each(Object.entries(ROLES))('%s is burgundy inside the public scope', (role, [, burgundy]) => {
    expect(scope).toContain(`--palette-${role}: var(--color-${burgundy});`);
  });

  it('keeps today’s values and moss as the accent', () => {
    expect(token('text')).toBe('#22201c');
    expect(token('ink-hover')).toBe('#38352f');
    expect(token('ink-active')).toBe('#141310');
    expect(token('accent')).toBe('#47573b');
    expect(scope).not.toMatch(/--color-accent/);
  });

  it('names each burgundy once', () => {
    const values = ['burgundy', 'burgundy-light', 'burgundy-mid', 'burgundy-dark'].map(token);
    expect(new Set(values).size).toBe(4);
    for (const value of values) expect(sheet.split(value)).toHaveLength(2);
  });

  it('draws the focus ring with the focus role', () => {
    expect(read('styles/base.css')).toMatch(/outline: 2px solid --theme\(--color-focus\);/);
  });
});

describe('contrast', () => {
  const grounds = ['bg', 'surface', 'paper', 'surface-sunken'];
  it.each(grounds)('burgundy text on %s reaches 4.5:1', (ground) => {
    expect(contrast(token('burgundy'), token(ground))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('burgundy-light'), token(ground))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['burgundy', 'burgundy-light', 'burgundy-dark'])(
    'button text on %s reaches 4.5:1',
    (fill) => expect(contrast(token('text-on-ink'), token(fill))).toBeGreaterThanOrEqual(4.5),
  );

  it('focus ring and secondary text reach their minimum on the ground', () => {
    expect(contrast(token('burgundy'), token('bg'))).toBeGreaterThanOrEqual(3);
    expect(contrast(token('text-muted'), token('bg'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('text-secondary'), token('bg'))).toBeGreaterThanOrEqual(4.5);
  });
});

it('draws the link preview with copies of the tokens', () => {
  const og = read('components/landing/og.tsx');
  const copy = (key: string) => og.match(new RegExp(`\\b${key}: '(#[0-9a-f]{6})'`))?.[1];
  expect(copy('bg')).toBe(token('bg'));
  expect(copy('paper')).toBe(token('paper'));
  expect(copy('line')).toBe(token('line-strong'));
  expect(copy('ink')).toBe(token('text'));
  expect(copy('muted')).toBe(token('text-muted'));
  expect(copy('branch')).toBe(token('burgundy'));
});

it('leaves no blue ground or cold greys on the first screen', () => {
  const hero = read('components/landing/hero.module.css');
  expect(hero.match(/#[0-9a-f]{3,8}\b/gi)).toEqual(['#f5f1e6']);
  expect(read('components/landing/page-shell.tsx')).not.toMatch(/hero\.module|\.ground/);
});

describe('public scope', () => {
  it('wraps every page of the shell', () => {
    expect(read('components/landing/page-shell.tsx')).toContain(
      '<div className="palette-public flex min-h-dvh flex-col">',
    );
  });

  it('is set by no other file, so the cabinet, guest pages and invitations keep ink and moss', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (readFileSync(path, 'utf8').includes('palette-public')) files.push(path);
      }
    };
    const root = new URL('../src/', import.meta.url).pathname;
    walk(root);
    expect(files.map((path) => path.slice(root.length)).sort()).toEqual([
      'app/(auth)/layout.tsx',
      'components/landing/page-shell.tsx',
      'styles/tokens.css',
    ]);
  });
});

const studio = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
const passThrough = ({ children }: { children: ReactNode }) => children;

vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }));
vi.mock('@/components/access/subdomain-brand', () => ({
  subdomainBrand: async () => studio.current,
}));
vi.mock('@/components/access/brand-theme', () => ({
  BrandTheme: ({ accent, children }: { accent: string; children: ReactNode }) =>
    createElement('div', { 'data-accent': accent }, children),
}));
vi.mock('@/components/access/brand-mark', () => ({ BrandMark: () => null }));
vi.mock('@/components/auth/stationery-card', () => ({ StationeryCard: () => null }));
vi.mock('@/components/shell/language-row', () => ({ LanguageRow: () => null }));
vi.mock('@/components/ui/wordmark', () => ({ Wordmark: () => null }));
vi.mock('@/components/ui/cx', () => import('../src/components/ui/cx.js'));
vi.mock('@/i18n/client-messages', () => ({ ClientMessages: passThrough }));

describe('sign-in pages', () => {
  const render = async () => {
    const { default: AuthLayout } = await import('../src/app/(auth)/layout.js');
    return renderToStaticMarkup(await AuthLayout({ children: 'form' }));
  };
  beforeEach(() => {
    studio.current = null;
  });

  it('wear the public palette on the product’s address', async () => {
    expect(await render()).toContain('palette-public');
  });

  it('keep the studio’s accent and no burgundy on a studio’s address', async () => {
    studio.current = { name: 'Studio', accentColor: '#225588', poweredBy: false };
    const html = await render();
    expect(html).toContain('data-accent="#225588"');
    expect(html).not.toContain('palette-public');
  });
});

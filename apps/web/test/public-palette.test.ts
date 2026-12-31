import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contrast } from '../src/templates/theme.js';

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const sheet = read('styles/tokens.css');
const staticBlock = sheet.match(/@theme static \{([\s\S]*?)\n\}/)?.[1] ?? '';

/** Values of the static tokens, `--color-bg` → `#f6f6f6`. */
const TOKENS = Object.fromEntries(
  [...staticBlock.matchAll(/^\s*--color-([a-z-]+): (#[0-9a-f]{6});$/gm)].map((m) => [m[1], m[2]!]),
) as Record<string, string>;
const token = (name: string) => {
  const value = TOKENS[name];
  if (!value) throw new Error(`no token --color-${name}`);
  return value;
};

const NEUTRAL_KEYS = [
  'bg',
  'surface',
  'surface-sunken',
  'surface-group',
  'paper',
  'mat',
  'canvas',
  'canvas-dot',
  'wall',
  'table',
  'table-line',
  'text',
  'text-secondary',
  'text-muted',
  'text-on-ink',
  'ink-hover',
  'ink-active',
  'line',
  'line-soft',
  'line-strong',
  'control',
] as const;

const channelSpread = (hex: string) => {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return Math.max(...channels) - Math.min(...channels);
};

/** Role → burgundy token used as the default fallback. */
const ROLES = {
  action: 'burgundy',
  'action-hover': 'burgundy-light',
  'action-active': 'burgundy-dark',
  link: 'burgundy',
  nav: 'burgundy',
  focus: 'burgundy',
} as const;

const OLD_BEIGE = [
  '#f4f0e7',
  '#fcfaf5',
  '#ece7da',
  '#f7f4ec',
  '#faf7ef',
  '#e7e1d2',
  '#eeeadf',
  '#bdb6a4',
  '#fbf9f3',
  '#fffefa',
  '#22201c',
  '#46423a',
  '#68635a',
  '#e2dccd',
  '#eee9dd',
  '#cbc3b0',
  '#8b8473',
  '#8f8877',
  '#38352f',
  '#141310',
  '#f4e2dc',
  '#f2e7cc',
  '#e5e8d9',
] as const;

describe('role tokens', () => {
  const scope = sheet.match(/\.palette-public \{([^}]*)\}/)?.[1] ?? '';

  it.each(Object.entries(ROLES))('%s defaults to burgundy', (role, burgundy) => {
    expect(sheet).toContain(`--color-${role}: var(--palette-${role}, var(--color-${burgundy}));`);
  });

  it.each(Object.entries(ROLES))('%s stays burgundy inside the public scope', (role, burgundy) => {
    expect(scope).toContain(`--palette-${role}: var(--color-${burgundy});`);
  });

  it('overrides roles on guest pages and portaled controls', () => {
    expect(sheet).toMatch(
      /\[data-guest\],\s*:root:has\(\[data-guest\]\)\s*\{[\s\S]*--palette-link: var\(--color-accent\);/,
    );
  });

  it('keeps measured neutrals and moss as the accent', () => {
    expect(token('bg')).toBe('#f6f6f6');
    expect(token('text')).toBe('#1f1f1f');
    expect(token('accent')).toBe('#47573b');
    expect(sheet).toMatch(/:root:has\(\.palette-public\)\s*\{[\s\S]*--color-bg: #ffffff;/);
    expect(sheet).toMatch(/:root:has\(\[data-guest\]\)\s*\{[\s\S]*--color-bg: #f6f6f6;/);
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

describe('neutral tokens', () => {
  it.each(NEUTRAL_KEYS)('%s has channels at most 3 apart', (name) => {
    expect(channelSpread(token(name))).toBeLessThanOrEqual(3);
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

const repoRoot = new URL('../../../', import.meta.url).pathname;
const toRgbText = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return [`${r} ${g} ${b}`, `${r}, ${g}, ${b}`];
};
const OLD_BEIGE_MARKERS = [...OLD_BEIGE, ...OLD_BEIGE.flatMap((hex) => toRgbText(hex))] as const;

it('leaves old beige values only in invitation templates and envelope letter paper', () => {
  const webSrc = join(repoRoot, 'apps/web/src');
  const templatesRoot = join(webSrc, 'templates');
  const siteTemplates = join(repoRoot, 'packages/core/src/site/templates.ts');
  const heroCss = join(webSrc, 'components/landing/hero.module.css');
  const scanRoots = [
    webSrc,
    join(repoRoot, 'apps/api/src/mail'),
    join(repoRoot, 'packages/core/src/brand'),
  ];
  const hits: string[] = [];
  const allowFile = (path: string) =>
    path === siteTemplates ||
    path === heroCss ||
    path.startsWith(templatesRoot + '/') ||
    path === templatesRoot;
  const walk = (dir: string, inTemplates: boolean) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const templates = inTemplates || path.startsWith(templatesRoot);
      if (statSync(path).isDirectory()) walk(path, templates);
      else if (!/\.(ts|tsx|css|svg)$/i.test(name)) continue;
      else if (allowFile(path) || templates) continue;
      else {
        const text = readFileSync(path, 'utf8').toLowerCase();
        for (const marker of OLD_BEIGE_MARKERS) {
          if (text.includes(marker)) hits.push(`${path.slice(repoRoot.length)}: ${marker}`);
        }
      }
    }
  };
  for (const root of scanRoots) walk(root, root === templatesRoot);
  expect(hits).toEqual([]);
});

it('draws underlined text with the link role outside templates and the studio preview', () => {
  const webSrc = join(repoRoot, 'apps/web/src');
  const templatesRoot = join(webSrc, 'templates');
  const allow = join(webSrc, 'components/studio/brand/preview.tsx');
  const hits: string[] = [];
  const walk = (dir: string, inTemplates: boolean) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const templates = inTemplates || path.startsWith(templatesRoot);
      if (statSync(path).isDirectory()) walk(path, templates);
      else if (!/\.tsx$/i.test(name) || templates || path === allow) continue;
      else {
        const lines = readFileSync(path, 'utf8').split('\n');
        lines.forEach((line, index) => {
          if (line.includes('underline') && line.includes('text-accent')) {
            hits.push(`${path.slice(repoRoot.length)}:${index + 1}`);
          }
        });
      }
    }
  };
  walk(webSrc, false);
  expect(hits).toEqual([]);
});

describe('public scope', () => {
  it('wraps every page of the shell', () => {
    expect(read('components/landing/page-shell.tsx')).toContain(
      '<div className="palette-public flex min-h-dvh flex-col">',
    );
  });

  it('is set by no other file, so guest pages and invitations keep their overrides', () => {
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

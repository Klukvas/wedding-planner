import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contrast } from '../src/templates/theme.js';

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const sheet = read('styles/tokens.css');
const staticBlock = sheet.match(/@theme static \{([\s\S]*?)\n\}/)?.[1] ?? '';

/** Values of the static tokens, `--color-bg` → `#eaf1f5`. */
const TOKENS = Object.fromEntries(
  [...staticBlock.matchAll(/^\s*--color-([a-z-]+): (#[0-9a-f]{6});$/gm)].map((m) => [m[1], m[2]!]),
) as Record<string, string>;
const token = (name: string) => {
  const value = TOKENS[name];
  if (!value) throw new Error(`no token --color-${name}`);
  return value;
};

/** Pin direction 1 — values live in blue-palette-plan.md and tokens.css. */
const PINNED: Record<string, string> = {
  bg: '#eaf1f5',
  surface: '#ffffff',
  paper: '#ffffff',
  'surface-sunken': '#dce7ed',
  text: '#1f2326',
  'text-secondary': '#38444a',
  'text-muted': '#4c595f',
  'line-strong': '#b3c4cd',
  control: '#647a86',
  accent: '#2f647d',
  'accent-soft': '#d3e4ec',
  burgundy: '#6d2a3c',
  hero: '#cfdfe8',
  rose: '#f7e6ea',
  dark: '#3a1420',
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

const LIGHT_GROUNDS = ['bg', 'surface', 'paper', 'surface-sunken', 'hero', 'rose'] as const;
const TONE_DARK_TEXT = {
  text: token('on-dark'),
  'text-secondary': token('on-dark'),
  'text-muted': token('on-dark-muted'),
  action: token('rose'),
  'action-text': token('dark'),
};

describe('role tokens', () => {
  const scope = sheet.match(/\.palette-public \{([^}]*)\}/)?.[1] ?? '';

  it.each(Object.entries(ROLES))('%s defaults to burgundy', (role, burgundy) => {
    expect(sheet).toContain(`--color-${role}: var(--palette-${role}, var(--color-${burgundy}));`);
  });

  it.each(Object.entries(ROLES))('%s stays burgundy inside the public scope', (role, burgundy) => {
    expect(scope).toContain(`--palette-${role}: var(--color-${burgundy});`);
  });

  it('sets the guest tool ground to the cabinet blue without moss link overrides', () => {
    expect(sheet).toMatch(
      /\[data-guest\],\s*:root:has\(\[data-guest\]\)\s*\{[\s\S]*--color-bg: #eaf1f5;/,
    );
    expect(sheet).not.toMatch(/\[data-guest\][\s\S]*--palette-link: var\(--color-accent\)/);
  });

  it('keeps direction 1 token values', () => {
    for (const [name, value] of Object.entries(PINNED)) {
      expect(token(name)).toBe(value);
    }
    expect(sheet).toMatch(/:root:has\(\.palette-public\)\s*\{[\s\S]*--color-bg: #ffffff;/);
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
  it.each(LIGHT_GROUNDS)('primary text on %s reaches 4.5:1', (ground) => {
    expect(contrast(token('text'), token(ground))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('text-secondary'), token(ground))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('text-muted'), token(ground))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(LIGHT_GROUNDS)('burgundy link and button fill on %s reach 4.5:1', (ground) => {
    expect(contrast(token('burgundy'), token(ground))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('text-on-ink'), token('burgundy'))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(LIGHT_GROUNDS)('accent and control on %s meet their minimum', (ground) => {
    expect(contrast(token('accent'), token(ground))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('control'), token(ground))).toBeGreaterThanOrEqual(3);
    expect(contrast(token('burgundy'), token(ground))).toBeGreaterThanOrEqual(3);
  });

  it('reads on the dark tone ground', () => {
    const ground = token('dark');
    expect(contrast(TONE_DARK_TEXT.text, ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(TONE_DARK_TEXT['text-muted'], ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(TONE_DARK_TEXT['action-text'], TONE_DARK_TEXT.action)).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});

it('draws the link preview with copies of the tokens', () => {
  const og = read('components/landing/og.tsx');
  const copy = (key: string) => og.match(new RegExp(`\\b${key}: '(#[0-9a-f]{6})'`))?.[1];
  expect(copy('bg')).toBe(token('hero'));
  expect(copy('paper')).toBe(token('paper'));
  expect(copy('line')).toBe(token('line-strong'));
  expect(copy('ink')).toBe(token('text'));
  expect(copy('muted')).toBe(token('text-muted'));
  expect(copy('branch')).toBe(token('burgundy'));
});

it('draws the app icon branch in burgundy on white', () => {
  const icon = read('app/icon.svg');
  expect(icon).toContain('fill="#ffffff"');
  expect(icon).toMatch(/stroke="#6d2a3c"/);
  expect(icon).toMatch(/fill="#6d2a3c"/);
});

it('keeps only the white letter paper as a raw colour in the hero stylesheet', () => {
  const hero = read('components/landing/hero.module.css');
  expect(hero.match(/#[0-9a-f]{3,8}\b/gi)).toEqual(['#ffffff']);
  // The envelope shows its own white capture; the slider keeps the template's card.
  expect(read('components/landing/hero.tsx')).toContain('shot={SHOTS[locale].letter}');
  expect(read('components/landing/page-shell.tsx')).not.toMatch(/hero\.module|\.ground/);
});

const repoRoot = new URL('../../../', import.meta.url).pathname;

const hexToHsl = (hex: string) => {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const hue =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) / 6
      : max === g
        ? ((b - r) / d + 2) / 6
        : ((r - g) / d + 4) / 6;
  return { h: hue * 360, s, l };
};

const warmBeige = (hex: string) => {
  if (hex.toLowerCase() === token('warn-soft')) return false;
  const { h, s, l } = hexToHsl(hex);
  return l > 0.75 && h >= 25 && h <= 70 && s > 0.08;
};

const collectHex = (text: string) =>
  [...text.matchAll(/#([0-9a-f]{6})\b/gi)].map((m) => `#${m[1]!.toLowerCase()}`);

it('refuses warm cream or beige outside invitation templates', () => {
  const webSrc = join(repoRoot, 'apps/web/src');
  const templatesRoot = join(webSrc, 'templates');
  const siteTemplates = join(repoRoot, 'packages/core/src/site/templates.ts');
  const scanRoots = [
    webSrc,
    join(repoRoot, 'apps/api/src/mail'),
    join(repoRoot, 'apps/api/src/print'),
    join(repoRoot, 'packages/core/src/brand'),
  ];
  const hits: string[] = [];
  const allowFile = (path: string) =>
    path === siteTemplates ||
    path.startsWith(templatesRoot + '/') ||
    path === templatesRoot ||
    path.includes('/invitation/') ||
    path.endsWith('packages/core/src/print/theme.ts');
  const walk = (dir: string, inTemplates: boolean) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const templates = inTemplates || path.startsWith(templatesRoot);
      if (statSync(path).isDirectory()) walk(path, templates);
      else if (!/\.(ts|tsx|css|svg)$/i.test(name)) continue;
      else if (allowFile(path) || templates) continue;
      else {
        const text = readFileSync(path, 'utf8');
        for (const hex of collectHex(text)) {
          if (warmBeige(hex)) hits.push(`${path.slice(repoRoot.length)}: ${hex}`);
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

/** Declarations of the first rule whose selector is exactly `selector`. */
const declarations = (selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = sheet.match(new RegExp(`(?:^|\\n)\\s*${escaped} \\{([^}]*)\\}`))?.[1];
  if (body === undefined) throw new Error(`no rule ${selector}`);
  return Object.fromEntries(
    [...body.matchAll(/([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]),
  ) as Record<string, string>;
};

/**
 * The cascade a section of a public page sees: static tokens, then the public scope on :root,
 * then the section's own declarations. A blue section that paints var(--color-bg) came out white.
 */
const resolveIn = (tone: string) => {
  const vars: Record<string, string> = Object.fromEntries(
    Object.entries(TOKENS).map(([name, value]) => [`--color-${name}`, value]),
  );
  Object.assign(vars, declarations(':root:has(.palette-public)'));
  const own = declarations(tone);
  const resolve = (value: string): string =>
    value.replace(/var\((--[a-z-]+)\)/g, (_, name: string) => resolve(vars[name] ?? 'unset'));
  // The section's own custom properties override the inherited ones on its subtree.
  for (const [name, value] of Object.entries(own)) if (name.startsWith('--')) vars[name] = value;
  return { ground: resolve(own['background-color'] ?? ''), get: (n: string) => resolve(vars[n]!) };
};

describe('blue tone on public pages', () => {
  const blue = resolveIn('.tone-blue');

  it('stays the cabinet blue although the public scope whitens the page ground', () => {
    expect(resolveIn('.tone-hero').ground).toBe(token('hero'));
    expect(blue.get('--color-bg')).toBe(token('blue'));
    expect(blue.ground).toBe('#eaf1f5');
    // Inside the section, whatever paints "the ground" matches the section.
    expect(blue.get('--color-bg')).toBe('#eaf1f5');
  });

  it('keeps text, captions, field borders and focus readable on it', () => {
    expect(contrast(token('text'), blue.ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('text-secondary'), blue.ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('text-muted'), blue.ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('burgundy'), blue.ground)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('control'), blue.ground)).toBeGreaterThanOrEqual(3);
  });

  it('puts the home hall and questions on it and draws rules only between white sections', () => {
    expect(read('components/landing/home.tsx')).toMatch(
      /<Section tone="blue" labelledBy="hall-title">/,
    );
    expect(read('components/landing/abilities.tsx')).toMatch(
      /<Section tone="blue" labelledBy="can-title">/,
    );
    expect(read('components/landing/abilities.tsx')).not.toMatch(/tone="rose"/);
    expect(read('app/[locale]/studios/page.tsx')).toMatch(/<Faq [^>]*tone="rose"/);
    expect(read('app/[locale]/page.tsx')).toMatch(/<Faq [^>]*tone="blue"/);
    expect(read('components/landing/parts.tsx')).not.toContain("'border-t border-line-strong' :");
    expect(read('components/landing/home.tsx')).not.toMatch(
      /className="border-t border-line-strong py-14/,
    );
    expect(declarations('.tone-plain + .tone-plain')['border-top']).toContain(
      '--color-line-strong',
    );
  });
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

  it('put a white card with only a quiet edge on the blue half', async () => {
    const html = await render();
    expect(html).toContain('tone-blue');
    expect(html).toContain('bg-surface p-5 shadow-[0_0_0_1px_var(--color-line-soft)]');
  });

  it('keep the studio’s accent and no burgundy on a studio’s address', async () => {
    studio.current = { name: 'Studio', accentColor: '#225588', poweredBy: false };
    const html = await render();
    expect(html).toContain('data-accent="#225588"');
    expect(html).not.toContain('palette-public');
  });
});

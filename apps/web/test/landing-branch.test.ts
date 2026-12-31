import { readFileSync, writeFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OliveBranch } from '../src/components/botanical/olive-branch.js';
import { contrast } from '../src/templates/theme.js';

// The app's path alias is not set up for the test runner.
vi.mock('@/components/ui/cx', () => import('../src/components/ui/cx.js'));

/**
 * The closing ornament of the public pages is a static file, so its 10 kB of paths stay out of
 * the HTML. This test draws it again with the shared generator and compares.
 * Refresh after a change of the generator or the colour token:
 *   UPDATE_BRANCH=1 pnpm exec vitest run --project web apps/web/test/landing-branch.test.ts
 */
const FILE = new URL('../src/components/landing/closing-branch.svg', import.meta.url);
const TOKENS = new URL('../src/styles/tokens.css', import.meta.url);

/** The props `Closing` drew the branch with when it was inline. */
const SHAPE = { width: 420, height: 120, seed: 21, leaves: 13, fruits: 3 } as const;
/** The last leaf reaches x ≈ 439: inline it overflowed the box, an image would clip it. */
const VIEW_WIDTH = 440;

function tokenValue(name: string): string {
  const value = new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6});`, 'i').exec(
    readFileSync(TOKENS, 'utf8'),
  );
  if (!value?.[1]) throw new Error(`--color-${name} is missing from tokens.css`);
  return value[1];
}

/**
 * The branch sits only on the dark closing section, and as an <img> it cannot pick up the
 * section's colour, so the file carries the muted rose line of the dark set itself.
 */
const branchLine = () => tokenValue('on-dark-muted');

/**
 * The inline SVG as a standalone file. The page's `.botanical` rules (base.css) become
 * attributes: strokes keep 1 px at any size, hairlines 0.5.
 */
function drawBranch(): string {
  const inline = renderToStaticMarkup(createElement(OliveBranch, SHAPE));
  const parts = /^<svg([^>]*)>([\s\S]*)<\/svg>$/.exec(inline);
  if (!parts?.[1] || !parts[2]) throw new Error('OliveBranch no longer renders one <svg>');
  const root = parts[1]
    .replace(/ (aria-hidden|focusable|class)="[^"]*"/g, '')
    .replace(/ viewBox="[^"]*"/, '')
    .replace(/currentColor/g, branchLine());
  const size = `width="${VIEW_WIDTH}" height="${SHAPE.height}" viewBox="0 0 ${VIEW_WIDTH} ${SHAPE.height}"`;
  const body = parts[2]
    .replace(/<(path|ellipse) /g, '<$1 vector-effect="non-scaling-stroke" ')
    .replace(/ class="hair"/g, ' stroke-width="0.5"')
    .replace(/></g, '>\n<');
  return `<svg xmlns="http://www.w3.org/2000/svg" ${size}${root}>\n${body}\n</svg>\n`;
}

describe('closing branch file', () => {
  it('matches what OliveBranch draws today', () => {
    const drawn = drawBranch();
    if (process.env.UPDATE_BRANCH) writeFileSync(FILE, drawn);
    const saved = readFileSync(FILE, 'utf8');
    expect(
      saved === drawn,
      'closing-branch.svg is out of date. Refresh it with ' +
        'UPDATE_BRANCH=1 pnpm exec vitest run --project web apps/web/test/landing-branch.test.ts',
    ).toBe(true);
  });

  it('stays visible on the dark closing ground', () => {
    // Decorative line art: the 3:1 minimum for graphics, not the 4.5:1 for text.
    expect(readFileSync(FILE, 'utf8')).toContain(`stroke="${branchLine()}"`);
    expect(contrast(branchLine(), tokenValue('dark'))).toBeGreaterThanOrEqual(3);
  });

  it('keeps every stroke inside the view box', () => {
    const xs = [...drawBranch().matchAll(/ d="([^"]+)"/g)].flatMap((m) =>
      (m[1]?.match(/-?\d+(\.\d+)?/g) ?? []).filter((_, i) => i % 2 === 0).map(Number),
    );
    expect(Math.min(...xs)).toBeGreaterThan(0);
    expect(Math.max(...xs)).toBeLessThan(VIEW_WIDTH);
  });
});

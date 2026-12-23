/** WCAG 1.4.10: at 320 px nothing may scroll sideways, so the page sets no width of its own. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('a 320 px window', () => {
  it('gets no page that is wider than it', () => {
    const css = readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8');
    expect(css).not.toMatch(/\bmin-width:\s*\d+px/);
  });
});

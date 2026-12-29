import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AA_TEXT_CONTRAST,
  ACCENT_SURFACES,
  checkAccent,
  contrastRatio,
  nearestPassingAccent,
  softAccent,
} from '../src/brand/color.js';
import { subdomainProblem } from '../src/brand/subdomain.js';

describe('accent colour', () => {
  it('is checked against the surfaces the web really uses', () => {
    const css = readFileSync(
      new URL('../../../apps/web/src/styles/tokens.css', import.meta.url),
      'utf8',
    );
    for (const [name, value] of Object.entries(ACCENT_SURFACES)) {
      expect(css).toContain(`--color-${name}: ${value};`);
    }
  });

  it('measures contrast as WCAG does', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  it('passes a dark colour unchanged, in any letter case', () => {
    expect(checkAccent('#2F4F4F')).toMatchObject({ passes: true, suggestion: null });
    expect(nearestPassingAccent('#2f4f4f')).toBe('#2f4f4f');
  });

  it('suggests a passing darker shade for every failing colour', () => {
    for (const color of ['#ffffff', '#ffd1dc', '#ffff00', '#7fbf7f', '#808080']) {
      const { passes, suggestion } = checkAccent(color);
      expect(passes).toBe(false);
      expect(checkAccent(suggestion!).passes).toBe(true);
    }
  });

  it('keeps the suggestion close to the line', () => {
    const { ratios } = checkAccent(nearestPassingAccent('#ffd1dc'));
    const lowest = Math.min(...Object.values(ratios));
    expect(lowest).toBeGreaterThanOrEqual(AA_TEXT_CONTRAST);
    expect(lowest).toBeLessThan(AA_TEXT_CONTRAST + 0.2);
  });

  it('derives a light tint', () => {
    expect(contrastRatio(softAccent('#2f4f4f'), ACCENT_SURFACES.surface)).toBeLessThan(1.4);
  });
});

describe('subdomain', () => {
  it.each(['kvity', 'studio-lviv', 'abc', 'a1b'])('accepts %s', (value) => {
    expect(subdomainProblem(value)).toBeNull();
  });

  it.each(['ab', '-abc', 'abc-', 'ABC', 'a_b', 'a.b', 'xn--abc', 'квіти', 'a'.repeat(33)])(
    'refuses the shape of %s',
    (value) => {
      expect(subdomainProblem(value)).toBe('subdomain_format');
    },
  );

  it('keeps the service names for the service', () => {
    expect(subdomainProblem('www')).toBe('subdomain_reserved');
    expect(subdomainProblem('billing')).toBe('subdomain_reserved');
    expect(subdomainProblem('wedding-planner', ['Wedding Planner'])).toBe('subdomain_reserved');
    expect(subdomainProblem('weddingplanner', ['Wedding Planner'])).toBe('subdomain_reserved');
  });

  it.each([
    'wed-ding-planner',
    'wedding-planner-lviv',
    'my-weddingplanner',
    'sign-in',
    'si-gnin',
    'log-in',
    'lviv-login',
    'secure-pay',
    'kvity-support',
    'kvity-sign-in',
  ])('refuses the look-alike %s', (value) => {
    expect(subdomainProblem(value, ['Wedding Planner'])).toBe('subdomain_reserved');
  });

  it.each(['mirtelia', 'mirtelia-lviv', 'my-mirtelia', 'mir-telia'])(
    'keeps %s for the product Mirtelia',
    (value) => {
      expect(subdomainProblem(value, ['Mirtelia', 'mirtelia'])).toBe('subdomain_reserved');
    },
  );

  it('frees the old product name once the product is Mirtelia', () => {
    expect(subdomainProblem('weddingplanner', ['Mirtelia'])).toBeNull();
    expect(subdomainProblem('wedding', ['Mirtelia'])).toBe('subdomain_reserved');
    expect(subdomainProblem('www', ['Mirtelia'])).toBe('subdomain_reserved');
  });

  it.each(['design-inn', 'designinc', 'blogin-studio', 'wedding-flowers'])(
    'does not read a word into %s',
    (value) => {
      expect(subdomainProblem(value, ['Wedding Planner'])).toBeNull();
    },
  );
});

/**
 * Whatever colours reach a guest page, from the helper or from a saved choice, every piece of
 * text on it has to be readable on every ground it can lie on.
 */
import { TEMPLATE_KEYS, type TemplateKey, type ThemeTokens } from '@wp/core/contracts/site';
import { contrast } from '@wp/core/site/color';
import { TEMPLATE_THEMES } from '@wp/core/site/templates';
import {
  GRAIN_SHARE,
  GRAIN_TONE,
  isFramed,
  mayFade,
  mayGrain,
  resolveTheme,
  sheetColors,
  tintOf,
} from '@wp/core/site/theme';
import { describe, expect, it } from 'vitest';
import { safeTokens } from '../../src/modules/ai/design.js';

const SEEDS = 4000;
/** Thousands of palettes, on a machine that may be busy with other suites. */
const LIMIT_MS = 60_000;

function random(seed: number) {
  let state = seed + 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hex = (next: () => number, from = 0, span = 256) =>
  `#${[0, 1, 2]
    .map(() =>
      Math.min(255, from + Math.floor(next() * span))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

function palette(seed: number): ThemeTokens {
  const next = random(seed);
  // Every other paper is a middle tone: there the grounds and the inks have the least room.
  const paper = seed % 2 ? hex(next) : hex(next, 40, 110);
  return {
    bg: hex(next),
    paper,
    ink: hex(next),
    inkMuted: hex(next),
    accent: hex(next),
    rule: hex(next),
  };
}

/** Every pair below the floor, named. */
function failures(tokens: ThemeTokens, key: TemplateKey): string[] {
  const { paper, ink, inkMuted, accent } = tokens;
  const sheet = sheetColors(tokens);
  const { surface, surfaceSunken: sunken } = sheet;
  const found: string[] = [];
  const need = (name: string, min: number, color: string, ...grounds: string[]) => {
    for (const ground of grounds) {
      const ratio = contrast(color, ground);
      if (ratio < min) found.push(`${name} ${color} on ${ground}: ${ratio.toFixed(2)}`);
    }
  };
  need('text', 4.5, ink, paper, surface, sunken, sheet.accentSoft, tintOf(tokens));
  need('secondary', 4.5, sheet.textSecondary, paper, surface, sunken);
  need('muted', 4.5, sheet.textMuted, paper, surface);
  need('muted on the page', 4.5, inkMuted, paper, tintOf(tokens));
  need('accent on the page', 4.5, accent, paper, tintOf(tokens));
  need('error', 4.5, sheet.danger, paper, surface, sheet.dangerSoft);
  need('warning', 4.5, sheet.warn, paper, surface, sheet.warnSoft);
  need('on a fill', 4.5, paper, ink, sheet.inkHover, sheet.danger, sheet.dangerHover);
  need('field border', 3, sheet.control, paper, surface);
  // In a template that lays its card on a ground of the same tone, the page behind it is `bg` and
  // the same inks are printed on it. A framed one prints only the colour of `--inv-on-bg` there.
  const framed = isFramed(tokens);
  if (!isFramed(TEMPLATE_THEMES[key].palettes[0].tokens)) {
    need('text on bg', 4.5, ink, tokens.bg);
    need('muted on bg', 4.5, inkMuted, tokens.bg);
    need('accent on bg', 4.5, accent, tokens.bg);
  }
  for (const share of [0.78, 0.85]) {
    if (!mayFade(tokens, share)) continue;
    // The stylesheet fades these: what is left of the ink must still be readable.
    for (const [ground, color] of [
      [paper, ink],
      [tokens.bg, framed ? paper : ink],
    ] as const) {
      const ratio = composited(ground, color, share);
      if (ratio < 4.5) found.push(`faded ${share} ${color} on ${ground}: ${ratio.toFixed(3)}`);
    }
  }
  if ((key === 'olive' || key === 'letter') && mayGrain(tokens)) {
    // The page draws noise over these grounds; the words must be readable on the grain too.
    for (const [ground, colors] of [
      [tokens.paper, [ink, inkMuted, accent]],
      [tokens.bg, framed ? [paper] : [ink, inkMuted, accent]],
    ] as const) {
      const grained = blend(ground, GRAIN_TONE, GRAIN_SHARE);
      for (const color of colors) {
        const ratio = composited(grained, color, 1);
        // The blend above is unrounded, so a hundredth may be lost to the core's rounding.
        if (ratio < 4.49) found.push(`grain ${color} on ${grained}: ${ratio.toFixed(3)}`);
      }
    }
  }
  return found;
}

/** `over` drawn on `ground` at `alpha`, as a colour. */
function blend(ground: string, over: string, alpha: number): string {
  const channels = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const under = channels(ground);
  return `#${channels(over)
    .map((c, i) => Math.round(under[i]! + (c - under[i]!) * alpha))
    .map((c) => c.toString(16).padStart(2, '0'))
    .join('')}`;
}

/** The contrast of a colour drawn at `alpha` over its ground, as a browser blends it: unrounded. */
function composited(ground: string, over: string, alpha: number): number {
  const channels = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const light = (color: number[]) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
      const c = color[i]! / 255;
      return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
  const under = channels(ground);
  const blended = channels(over).map((c, i) => under[i]! + (c - under[i]!) * alpha);
  const [high, low] = [light(blended), light(under)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

/** What the guest page draws with once these colours have been saved. */
const shown = (key: TemplateKey, tokens: ThemeTokens) =>
  resolveTheme(TEMPLATE_THEMES[key].palettes[0].tokens, tokens).tokens;

describe('contrast of the guest pages', () => {
  it('holds for every built-in palette', () => {
    for (const key of TEMPLATE_KEYS) {
      for (const { id, tokens } of TEMPLATE_THEMES[key].palettes) {
        expect(failures(shown(key, tokens), key), `${key} ${id}`).toEqual([]);
      }
    }
  });

  it(
    'holds for any colours the helper lets through',
    () => {
      for (let seed = 0; seed < SEEDS; seed += 1) {
        const key = TEMPLATE_KEYS[seed % TEMPLATE_KEYS.length]!;
        const tokens = shown(key, safeTokens(key, palette(seed)));
        const found = failures(tokens, key);
        if (found.length) expect.fail(`seed ${seed}, ${key}, ${JSON.stringify(tokens)}: ${found}`);
      }
    },
    LIMIT_MS,
  );

  it(
    'holds for any colours saved without the helper',
    () => {
      for (let seed = 0; seed < SEEDS; seed += 1) {
        const key = TEMPLATE_KEYS[seed % TEMPLATE_KEYS.length]!;
        const tokens = shown(key, palette(seed + SEEDS));
        const found = failures(tokens, key);
        if (found.length) expect.fail(`seed ${seed}, ${key}, ${JSON.stringify(tokens)}: ${found}`);
      }
    },
    LIMIT_MS,
  );

  it('holds on a middle-toned paper, which the helper accepts for a dark template', () => {
    for (const key of ['evening', 'lemon'] as const) {
      const base = TEMPLATE_THEMES[key].palettes[0].tokens;
      for (const paper of ['#5a6b58', '#6b6b6b', '#757575', '#7a5c4e']) {
        const tokens = shown(key, safeTokens(key, { ...base, paper, bg: paper }));
        expect(failures(tokens, key), `${key} ${paper}`).toEqual([]);
      }
    }
  });

  it('keeps the grain on every built-in palette of the grained templates', () => {
    for (const key of ['olive', 'letter'] as const) {
      for (const { id, tokens } of TEMPLATE_THEMES[key].palettes) {
        expect(mayGrain(shown(key, tokens)), `${key} ${id}`).toBe(true);
      }
    }
  });

  it('leaves the grain off where the words have nothing to spare', () => {
    const base = TEMPLATE_THEMES.olive.palettes[0].tokens;
    // This grey is readable on the paper itself, and no longer on its grain.
    const paper = '#ffffff';
    const tokens = { ...base, paper, bg: paper, inkMuted: '#757575' };
    expect(contrast(tokens.inkMuted, paper)).toBeGreaterThanOrEqual(4.5);
    expect(mayGrain(tokens)).toBe(false);
  });

  it('leaves the colours of the built-in palettes where they were readable already', () => {
    const night = TEMPLATE_THEMES.evening.palettes[0].tokens;
    expect(sheetColors(night).danger).toBe('#f3a593');
    expect(sheetColors(TEMPLATE_THEMES.olive.palettes[0].tokens).danger).toBe('#95321f');
    expect(mayFade(night, 0.78)).toBe(true);
  });
});

/**
 * Colours and type of the printed cards, taken from the wedding's invitation template. Cards are
 * printed on white or ivory stock without a background fill, so a template with dark paper
 * lends its paper colour to the ink, and every colour is darkened until it reads on white.
 */
import { FONT_PAIRS, type FontKey } from '@wp/config/fonts';
import { contrastRatio, luminance, nearestPassingAccent } from '../brand/color.js';
import { TEMPLATE_KEYS, type TemplateKey, type ThemeOverrides } from '../contracts/site.js';
import { TEMPLATE_THEMES } from '../site/templates.js';

export type CardFrame = 'double' | 'single' | 'rules' | 'arch';

export interface PrintTheme {
  template: TemplateKey;
  ink: string;
  muted: string;
  accent: string;
  rule: string;
  display: FontKey;
  text: FontKey;
  frame: CardFrame;
}

/** The only part of a printed card that the screen template has no counterpart of. */
const FRAMES: Record<TemplateKey, CardFrame> = {
  olive: 'double',
  evening: 'single',
  poster: 'rules',
  lemon: 'arch',
  letter: 'double',
  ticket: 'double',
  monogram: 'rules',
  photo: 'rules',
};

const WHITE = '#ffffff';
const HEX = /^#[0-9a-f]{6}$/;

/** Darkens a colour of the screen design until it reads on white. */
const onWhite = (color: string): string => {
  const hex = color.toLowerCase();
  return contrastRatio(hex, WHITE) >= 4.5 ? hex : nearestPassingAccent(hex);
};

/** A tint of the ink for hairlines and frames. */
function tint(color: string, share: number): string {
  const channels = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return `#${channels
    .map((c) => Math.round(255 - (255 - c) * share))
    .map((c) => c.toString(16).padStart(2, '0'))
    .join('')}`;
}

export function printTheme(templateKey: string, overrides: ThemeOverrides = {}): PrintTheme {
  const template = (TEMPLATE_KEYS as readonly string[]).includes(templateKey)
    ? (templateKey as TemplateKey)
    : 'olive';
  const { palettes, fontPairs } = TEMPLATE_THEMES[template];
  const defaults = palettes[0].tokens;
  const pick = (value: string | undefined, fallback: string) =>
    value && HEX.test(value.toLowerCase()) ? value.toLowerCase() : fallback;
  const paper = pick(overrides.paper, defaults.paper);
  const dark = luminance(paper) < 0.18;
  const ink = onWhite(dark ? paper : pick(overrides.ink, defaults.ink));
  const pair =
    FONT_PAIRS.find((p) => p.id === overrides.fontPair) ??
    FONT_PAIRS.find((p) => p.id === fontPairs[0])!;
  return {
    template,
    ink,
    muted: dark ? tint(ink, 0.82) : onWhite(pick(overrides.inkMuted, defaults.inkMuted)),
    accent: onWhite(pick(overrides.accent, defaults.accent)),
    rule: tint(ink, 0.32),
    display: pair.display,
    text: pair.text,
    frame: FRAMES[template],
  };
}

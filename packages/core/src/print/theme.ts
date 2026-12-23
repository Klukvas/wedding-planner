/**
 * Colours and type of the printed cards, taken from the wedding's invitation template. Cards are
 * printed on white or ivory stock without a background fill, so a template with dark paper
 * lends its paper colour to the ink, and every colour is darkened until it reads on white.
 *
 * The base colours repeat the first colourway of each template (design/system.md, section 9).
 */
import { FONT_PAIRS, type FontKey } from '@wp/config/fonts';
import { contrastRatio, luminance, nearestPassingAccent } from '../brand/color.js';
import { TEMPLATE_KEYS, type TemplateKey, type ThemeOverrides } from '../contracts/site.js';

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

interface Base {
  paper: string;
  ink: string;
  inkMuted: string;
  accent: string;
  pair: number;
  frame: CardFrame;
}

const base = (
  paper: string,
  ink: string,
  inkMuted: string,
  accent: string,
  pair: number,
  frame: CardFrame,
): Base => ({ paper, ink, inkMuted, accent, pair, frame });

const TEMPLATES: Record<TemplateKey, Base> = {
  olive: base('#faf7ef', '#22201c', '#46423a', '#47573b', 1, 'double'),
  evening: base('#1d2731', '#ede6d4', '#c9c3b4', '#cbbf9f', 2, 'single'),
  poster: base('#edebe3', '#142019', '#3f4a43', '#a23a1f', 3, 'rules'),
  lemon: base('#173428', '#efead6', '#cfcdb8', '#ead68c', 4, 'arch'),
  letter: base('#f6f1e6', '#2b2a33', '#4d4b56', '#7a3e4a', 5, 'double'),
  ticket: base('#f2e8d8', '#26221e', '#4d463f', '#1f4e5f', 11, 'double'),
  monogram: base('#efedf0', '#27222b', '#4b4551', '#5b4a6b', 9, 'rules'),
  photo: base('#fbfaf7', '#1e1e1c', '#4a4944', '#8a4b2d', 10, 'rules'),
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
  const defaults = TEMPLATES[template];
  const pick = (value: string | undefined, fallback: string) =>
    value && HEX.test(value.toLowerCase()) ? value.toLowerCase() : fallback;
  const paper = pick(overrides.paper, defaults.paper);
  const dark = luminance(paper) < 0.18;
  const ink = onWhite(dark ? paper : pick(overrides.ink, defaults.ink));
  const pair =
    FONT_PAIRS.find((p) => p.id === overrides.fontPair) ??
    FONT_PAIRS.find((p) => p.id === defaults.pair)!;
  return {
    template,
    ink,
    muted: dark ? tint(ink, 0.82) : onWhite(pick(overrides.inkMuted, defaults.inkMuted)),
    accent: onWhite(pick(overrides.accent, defaults.accent)),
    rule: tint(ink, 0.32),
    display: pair.display,
    text: pair.text,
    frame: defaults.frame,
  };
}

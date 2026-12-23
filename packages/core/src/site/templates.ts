/**
 * The data side of the eight invitation templates: colourways, type pairs and picture slots.
 * The layouts live in the web app; the API needs the same facts to validate choices and to
 * keep generated designs inside what a template can carry.
 */
import type { MediaSlot, TemplateKey, ThemeTokens } from '../contracts/site.js';

export interface Palette {
  id: string;
  tokens: ThemeTokens;
}

export interface TemplateTheme {
  key: TemplateKey;
  /** The first colourway is the default. */
  palettes: readonly [Palette, ...Palette[]];
  /** Ids from FONT_PAIRS; the first is the default. */
  fontPairs: readonly [number, ...number[]];
  /** Picture slots the layout can show. */
  slots: readonly MediaSlot[];
}

const palette = (
  id: string,
  bg: string,
  paper: string,
  ink: string,
  inkMuted: string,
  accent: string,
  rule: string,
): Palette => ({ id, tokens: { bg, paper, ink, inkMuted, accent, rule } });

export const TEMPLATE_THEMES: Readonly<Record<TemplateKey, TemplateTheme>> = {
  olive: {
    key: 'olive',
    palettes: [
      palette('olive', '#e7e1d2', '#faf7ef', '#22201c', '#46423a', '#47573b', '#b9b09a'),
      palette('clay', '#ece0d3', '#fbf5ee', '#2b201c', '#52443c', '#8c4a2f', '#c4ab97'),
      palette('slate', '#dde1e2', '#f8f8f6', '#1d2428', '#414b50', '#3f5a6b', '#a9b2b5'),
      palette('plum', '#e8e0e2', '#fbf7f5', '#2a1f27', '#4e4149', '#74405c', '#bfadb4'),
    ],
    fontPairs: [1, 6, 10],
    slots: ['vignette', 'monogram', 'background'],
  },
  evening: {
    key: 'evening',
    palettes: [
      palette('night', '#1d2731', '#1d2731', '#ede6d4', '#c9c3b4', '#cbbf9f', '#5b6570'),
      palette('forest', '#1b2a23', '#1b2a23', '#ece8d8', '#c5c6b6', '#c3bd8d', '#52655a'),
      palette('wine', '#341c24', '#341c24', '#f1e5da', '#d3c1ba', '#d8ab90', '#74545c'),
      palette('ink', '#1f1e1d', '#1f1e1d', '#ece7de', '#c3beb5', '#c9a97a', '#5d5a55'),
    ],
    fontPairs: [2, 7],
    slots: [],
  },
  poster: {
    key: 'poster',
    palettes: [
      palette('brick', '#edebe3', '#edebe3', '#142019', '#3f4a43', '#a23a1f', '#142019'),
      palette('cobalt', '#eceae4', '#eceae4', '#141a26', '#3f4756', '#2340a0', '#141a26'),
      palette('pine', '#efebdd', '#efebdd', '#1a1d17', '#46493f', '#1f5c45', '#1a1d17'),
      palette('berry', '#f0e9e6', '#f0e9e6', '#23141a', '#53414a', '#96214f', '#23141a'),
    ],
    fontPairs: [3, 9],
    slots: ['hero'],
  },
  lemon: {
    key: 'lemon',
    palettes: [
      palette('garden', '#173428', '#173428', '#efead6', '#cfcdb8', '#ead68c', '#8f9a6d'),
      palette('navy', '#18263f', '#18263f', '#efe9da', '#c6c8d0', '#efc97e', '#7c7f7a'),
      palette('terracotta', '#6e2c1c', '#6e2c1c', '#f8ecdc', '#ecd4c3', '#f4d58f', '#bd8d62'),
      palette('linen', '#f3eee0', '#f3eee0', '#1f3326', '#485a4d', '#7d5f0e', '#b7a878'),
    ],
    fontPairs: [4, 10],
    slots: [],
  },
  letter: {
    key: 'letter',
    palettes: [
      palette('rosewood', '#e9e2d5', '#f6f1e6', '#2b2a33', '#4d4b56', '#7a3e4a', '#c3b7a3'),
      palette('ink', '#e2e3e1', '#f5f4ee', '#1f2838', '#454d5c', '#2f4a7c', '#b6bac0'),
      palette('sage', '#dfe2d6', '#f4f3e9', '#262d26', '#495249', '#4f6647', '#b4bba6'),
      palette('sepia', '#e8ddca', '#f7efdf', '#33261a', '#574837', '#8a5220', '#c5ae8a'),
    ],
    fontPairs: [5, 8],
    slots: ['vignette', 'background'],
  },
  ticket: {
    key: 'ticket',
    palettes: [
      palette('harbour', '#1f4e5f', '#f2e8d8', '#26221e', '#4d463f', '#1f4e5f', '#b9a88b'),
      palette('scarlet', '#7c2d22', '#f4ead9', '#2a201c', '#52443c', '#8f3022', '#c2a98d'),
      palette('moss', '#34462f', '#efead6', '#22261d', '#474d3d', '#3f5a34', '#adaf8b'),
      palette('midnight', '#1e2440', '#efebe0', '#1d1f2c', '#424658', '#33407a', '#b0aec0'),
    ],
    fontPairs: [11, 12],
    slots: ['background'],
  },
  monogram: {
    key: 'monogram',
    palettes: [
      palette('lilac', '#efedf0', '#efedf0', '#27222b', '#4b4551', '#5b4a6b', '#c6c0cb'),
      palette('pearl', '#eceeec', '#eceeec', '#1f2624', '#434c49', '#3d5c55', '#bcc4c0'),
      palette('blush', '#f4ebe7', '#f4ebe7', '#2e2220', '#55433f', '#8a4a44', '#d3bfb8'),
      palette('sand', '#f1ece1', '#f1ece1', '#29251c', '#4e4737', '#70591f', '#cbc0a6'),
    ],
    fontPairs: [9, 1],
    slots: ['background', 'monogram'],
  },
  photo: {
    key: 'photo',
    palettes: [
      palette('amber', '#fbfaf7', '#fbfaf7', '#1e1e1c', '#4a4944', '#8a4b2d', '#cfcabd'),
      palette('olive', '#f8f8f3', '#f8f8f3', '#1d201a', '#464a3f', '#53602f', '#c4c8b4'),
      palette('sea', '#f6f8f8', '#f6f8f8', '#17222a', '#3f4c55', '#1f5b73', '#bfc9cd'),
      palette('noir', '#191816', '#191816', '#f1ede4', '#c4bfb4', '#d9b98a', '#55514a'),
    ],
    fontPairs: [10, 1],
    slots: ['hero'],
  },
};

export const defaultTokens = (key: TemplateKey): ThemeTokens =>
  TEMPLATE_THEMES[key].palettes[0].tokens;

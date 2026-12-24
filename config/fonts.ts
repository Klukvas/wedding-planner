/**
 * Whitelist of self-hosted font families (design/system.md, section 8). A family may be listed
 * only when the glyph test confirms REQUIRED_GLYPHS in the committed files of every style.
 *
 * The @font-face rules in apps/web/src/styles/fonts are generated from this list:
 * `node apps/web/scripts/fonts.mjs`.
 */
export const REQUIRED_GLYPHS = 'ąćęłńóśźżĄĆĘŁŃÓŚŹŻґєіїҐЄІЇ’';

export const FONT_DIR = 'apps/web/src/fonts';

export const FONT_SUBSETS = {
  latin:
    'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
  'latin-ext':
    'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
  cyrillic: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
  'cyrillic-ext': 'U+0460-052F,U+1C80-1C8A,U+20B4,U+2DE0-2DFF,U+A640-A69F,U+FE2E-FE2F',
} as const;

export type FontSubset = keyof typeof FONT_SUBSETS;
export type FontRole = 'ui' | 'serif' | 'script' | 'display';
export type FontStyle = 'normal' | 'italic';

export interface FontFile {
  /** Path relative to the repository root. */
  path: string;
  subset: FontSubset;
  weight: number;
  style: FontStyle;
  unicodeRange: string;
}

/**
 * Overrides that make a system font occupy the same box as the web font, so swapping it in
 * does not move the page. Measured against Arial and Times New Roman metrics.
 */
export interface FontMetrics {
  sizeAdjust: number;
  ascent: number;
  descent: number;
  lineGap: number;
}

export interface FontFamily<K extends string = string> {
  key: K;
  family: string;
  role: FontRole;
  fallback: 'serif' | 'sans-serif' | 'cursive';
  metrics: FontMetrics;
  files: readonly FontFile[];
}

const ALL: readonly FontSubset[] = ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext'];
/** These families ship no extended Cyrillic; Ukrainian lives in the basic subset. */
const BASIC: readonly FontSubset[] = ['latin', 'latin-ext', 'cyrillic'];

function family<K extends string>(
  key: K,
  name: string,
  role: FontRole,
  fallback: FontFamily['fallback'],
  styles: readonly string[],
  [sizeAdjust, ascent, descent, lineGap]: readonly [number, number, number, number],
  subsets: readonly FontSubset[] = ALL,
): FontFamily<K> {
  const files = styles.flatMap((entry) => {
    const italic = entry.endsWith('i');
    const weight = Number(italic ? entry.slice(0, -1) : entry);
    const style: FontStyle = italic ? 'italic' : 'normal';
    return subsets.map((subset) => ({
      path: `${FONT_DIR}/${key}-${subset}-${weight}-${style}.woff2`,
      subset,
      weight,
      style,
      unicodeRange: FONT_SUBSETS[subset],
    }));
  });
  return {
    key,
    family: name,
    role,
    fallback,
    metrics: { sizeAdjust, ascent, descent, lineGap },
    files,
  };
}

// Metrics are percentages: size-adjust, ascent, descent and line gap overrides.
export const FONT_WHITELIST = [
  family(
    'golos-text',
    'Golos Text',
    'ui',
    'sans-serif',
    ['400', '500', '600'],
    [106.8, 91.8, 20.6, 0],
  ),
  family(
    'cormorant-garamond',
    'Cormorant Garamond',
    'serif',
    'serif',
    ['400', '400i', '500'],
    [94.6, 97.7, 30.3, 0],
  ),
  family('eb-garamond', 'EB Garamond', 'serif', 'serif', ['400', '400i'], [93.1, 108.1, 32, 0]),
  family('oranienbaum', 'Oranienbaum', 'display', 'serif', ['400'], [97.3, 92, 26.7, 0]),
  family('spectral', 'Spectral', 'serif', 'serif', ['300', '300i'], [107, 98.9, 43.3, 0]),
  family(
    'noto-serif-display',
    'Noto Serif Display',
    'display',
    'serif',
    ['300', '300i'],
    [113.5, 94.2, 25.8, 0],
  ),
  family('onest', 'Onest', 'ui', 'sans-serif', ['400', '500', '600'], [104, 93.3, 29.3, 0]),
  family('yeseva-one', 'Yeseva One', 'display', 'serif', ['400'], [124, 73.8, 19.4, 0]),
  family('marck-script', 'Marck Script', 'script', 'cursive', ['400'], [100, 86.4, 38.5, 0], BASIC),
  family('literata', 'Literata', 'serif', 'serif', ['400', '400i'], [116.5, 101, 26.4, 0]),
  family('great-vibes', 'Great Vibes', 'script', 'cursive', ['400'], [71.7, 118.7, 55.9, 0]),
  family('bad-script', 'Bad Script', 'script', 'cursive', ['400'], [87.2, 151.9, 74.3, 0]),
  family('vollkorn', 'Vollkorn', 'serif', 'serif', ['400', '400i'], [106.6, 89.3, 41.4, 0]),
  family('caveat', 'Caveat', 'script', 'cursive', ['500'], [81.9, 117.3, 36.6, 0]),
  family('piazzolla', 'Piazzolla', 'serif', 'serif', ['400', '400i'], [108.3, 102.4, 28.6, 0]),
  family(
    'playfair-display',
    'Playfair Display',
    'display',
    'serif',
    ['400', '400i'],
    [109.7, 98.6, 22.9, 0],
    BASIC,
  ),
  family('source-serif-4', 'Source Serif 4', 'serif', 'serif', ['400'], [116.8, 88.7, 28.7, 0]),
  family('forum', 'Forum', 'display', 'serif', ['400'], [98.8, 86.6, 25.1, 0]),
  family('lora', 'Lora', 'serif', 'serif', ['400', '400i'], [114.1, 88.2, 24, 0]),
  family(
    'tenor-sans',
    'Tenor Sans',
    'display',
    'sans-serif',
    ['400'],
    [108.1, 85.1, 23.1, 0],
    BASIC,
  ),
  family(
    'old-standard-tt',
    'Old Standard TT',
    'serif',
    'serif',
    ['400', '400i'],
    [105.6, 72.1, 22.5, 22.3],
  ),
  family(
    'poiret-one',
    'Poiret One',
    'display',
    'sans-serif',
    ['400'],
    [94.1, 102.2, 22.1, 0],
    BASIC,
  ),
  family('alegreya', 'Alegreya', 'serif', 'serif', ['400'], [100, 101.6, 34.5, 0]),
] as const satisfies readonly FontFamily[];

export type FontKey = (typeof FONT_WHITELIST)[number]['key'];

/** The only families the cabinet and the guest form load by themselves. */
export const CABINET_FONTS: readonly FontKey[] = ['golos-text', 'cormorant-garamond'];

export interface FontPair {
  id: number;
  display: FontKey;
  text: FontKey;
}

export const FONT_PAIRS: readonly FontPair[] = [
  { id: 1, display: 'cormorant-garamond', text: 'eb-garamond' },
  { id: 2, display: 'oranienbaum', text: 'spectral' },
  { id: 3, display: 'noto-serif-display', text: 'onest' },
  { id: 4, display: 'yeseva-one', text: 'noto-serif-display' },
  { id: 5, display: 'marck-script', text: 'literata' },
  { id: 6, display: 'great-vibes', text: 'eb-garamond' },
  { id: 7, display: 'bad-script', text: 'vollkorn' },
  { id: 8, display: 'caveat', text: 'piazzolla' },
  { id: 9, display: 'playfair-display', text: 'source-serif-4' },
  { id: 10, display: 'forum', text: 'lora' },
  { id: 11, display: 'tenor-sans', text: 'old-standard-tt' },
  { id: 12, display: 'poiret-one', text: 'alegreya' },
];

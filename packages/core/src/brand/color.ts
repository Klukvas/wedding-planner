/** Studio accent colour: WCAG AA against the cabinet and stationery surfaces. Pure. */

/** Light surfaces of apps/web/src/styles/tokens.css an accent is drawn on; a test pins them. */
export const ACCENT_SURFACES = {
  bg: '#f4f0e7',
  surface: '#fcfaf5',
  paper: '#faf7ef',
} as const;
export type AccentSurface = keyof typeof ACCENT_SURFACES;

/** Text drawn on an accent fill. */
export const ON_ACCENT = ACCENT_SURFACES.surface;
export const AA_TEXT_CONTRAST = 4.5;

export const HEX_COLOR = /^#[0-9a-f]{6}$/;

type Rgb = [number, number, number];

const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

const toHex = (rgb: Rgb) =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

const linear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map(linear) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const lowestContrast = (hex: string) =>
  Math.min(...Object.values(ACCENT_SURFACES).map((surface) => contrastRatio(hex, surface)));

/**
 * The closest darker shade of the same hue that passes: all surfaces are light, so only
 * darkening can help. Scaling the channels keeps their ratios, hence hue and saturation.
 */
export function nearestPassingAccent(hex: string): string {
  if (lowestContrast(hex) >= AA_TEXT_CONTRAST) return hex;
  const rgb = toRgb(hex);
  for (let step = 255; step > 0; step -= 1) {
    const shade = toHex(rgb.map((c) => (c * step) / 256) as Rgb);
    if (lowestContrast(shade) >= AA_TEXT_CONTRAST) return shade;
  }
  return '#000000';
}

export interface AccentCheck {
  passes: boolean;
  /** Rounded down to two decimals, so a failing colour never shows as 4.5. */
  ratios: Record<AccentSurface, number>;
  /** null when the colour already passes. */
  suggestion: string | null;
}

export function checkAccent(color: string): AccentCheck {
  const hex = color.toLowerCase();
  const passes = lowestContrast(hex) >= AA_TEXT_CONTRAST;
  const ratios = Object.fromEntries(
    Object.entries(ACCENT_SURFACES).map(([name, surface]) => [
      name,
      Math.floor(contrastRatio(hex, surface) * 100) / 100,
    ]),
  ) as Record<AccentSurface, number>;
  return { passes, ratios, suggestion: passes ? null : nearestPassingAccent(hex) };
}

/** The tinted fill of selections (design/system.md): 12% accent mixed into the surface. */
export function softAccent(color: string): string {
  const accent = toRgb(color.toLowerCase());
  const base = toRgb(ACCENT_SURFACES.surface);
  return toHex(base.map((c, i) => c * 0.88 + accent[i]! * 0.12) as Rgb);
}

/** Canvas cannot use classes, so it reads the same design tokens from CSS. */
const TOKENS = {
  canvas: '--color-canvas',
  dot: '--color-canvas-dot',
  wall: '--color-wall',
  table: '--color-table',
  tableLine: '--color-table-line',
  text: '--color-text',
  secondary: '--color-text-secondary',
  muted: '--color-text-muted',
  onInk: '--color-text-on-ink',
  surface: '--color-surface',
  sunken: '--color-surface-sunken',
  line: '--color-line',
  lineSoft: '--color-line-soft',
  lineStrong: '--color-line-strong',
  control: '--color-control',
  accent: '--color-accent',
  accentSoft: '--color-accent-soft',
  danger: '--color-danger',
  dangerSoft: '--color-danger-soft',
  warn: '--color-warn',
  guide: '--color-guide',
  ui: '--font-ui',
  display: '--font-display',
} as const;

export type Theme = Record<keyof typeof TOKENS, string> & {
  /** The display face with figures that stand on the line, for table numbers. */
  numerals: string;
};

export function readTheme(element: Element): Theme {
  const style = getComputedStyle(element);
  const theme = Object.fromEntries(
    Object.entries(TOKENS).map(([key, name]) => [key, style.getPropertyValue(name).trim()]),
  ) as Theme;
  theme.numerals = theme.display;
  return theme;
}

const NUMERALS = 'Lining Numerals';

/**
 * The display face draws old-style figures, where 1 reads as a capital I. A canvas that is not
 * in the document ignores CSS font features, so the face is loaded once more with them.
 */
async function loadLiningNumerals(theme: Theme): Promise<void> {
  const family = theme.display.split(',')[0]!.replaceAll(/['"]/g, '').trim();
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const { style } = rule;
      const source = style.getPropertyValue('src').match(/url\("?([^")]+)"?\)/)?.[1];
      if (
        !source ||
        !source.includes('latin-500') ||
        !style.getPropertyValue('font-family').includes(family)
      ) {
        continue;
      }
      const url = new URL(source, sheet.href ?? document.baseURI).href;
      const face = new FontFace(NUMERALS, `url("${url}")`, {
        weight: '500',
        featureSettings: '"lnum"',
      });
      document.fonts.add(await face.load());
      theme.numerals = `'${NUMERALS}', ${theme.display}`;
      return;
    }
  }
}

/** Canvas text drawn before its font has arrived would keep the fallback. */
export async function loadCanvasFonts(theme: Theme): Promise<void> {
  const sample = 'Аґєії Ąłż 0123';
  await Promise.all([
    ...[`400 16px ${theme.ui}`, `500 16px ${theme.ui}`, `500 16px ${theme.display}`].map((font) =>
      document.fonts.load(font, sample).catch(() => []),
    ),
    loadLiningNumerals(theme).catch(() => undefined),
  ]);
}

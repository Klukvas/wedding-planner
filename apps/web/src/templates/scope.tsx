import { FONT_PAIRS, FONT_WHITELIST, type FontKey } from '@wp/config/fonts';
import type { ThemeOverrides, ThemeTokens } from '@wp/core/contracts/site';
import type { CSSProperties, ReactNode } from 'react';
import { isDarkPaper } from '@wp/core/site/color';
import { isFramed, mayFade, mayGrain, resolveTheme, sheetColors, tintOf } from './theme';
import type { InvitationTemplate } from './types';

export interface TemplateLook {
  tokens: ThemeTokens;
  display: FontKey;
  text: FontKey;
}

export function templateLook(
  template: InvitationTemplate,
  overrides: ThemeOverrides = {},
): TemplateLook {
  const wanted = overrides.fontPair;
  const id = wanted && template.fontPairs.includes(wanted) ? wanted : template.fontPair;
  const pair = FONT_PAIRS.find((entry) => entry.id === id) ?? FONT_PAIRS[0]!;
  return {
    tokens: resolveTheme(template.tokens, overrides).tokens,
    display: pair.display,
    text: pair.text,
  };
}

const font = (key: FontKey) => FONT_WHITELIST.find((entry) => entry.key === key)!;

function stack(key: FontKey): string {
  const { family, fallback } = font(key);
  return `'${family}', '${family} Fallback', ${fallback}`;
}

/** The lightest upright weight a family ships, so the browser never fakes one. */
const weight = (key: FontKey) =>
  Math.min(
    ...font(key)
      .files.filter((f) => f.style === 'normal')
      .map((f) => f.weight),
  );

export function themeStyle({ tokens, display, text }: TemplateLook): CSSProperties {
  // A handwritten face is for names; headings in it would be hard to read.
  const script = font(display).role === 'script';
  return {
    '--inv-bg': tokens.bg,
    '--inv-paper': tokens.paper,
    '--inv-ink': tokens.ink,
    '--inv-muted': tokens.inkMuted,
    '--inv-accent': tokens.accent,
    '--inv-rule': tokens.rule,
    // For words that sit on the page itself rather than on the card stock.
    '--inv-on-bg': isFramed(tokens) ? tokens.paper : tokens.ink,
    // A studio's logo is usually drawn for white paper: on a dark sheet it gets a light plate.
    '--inv-logo-plate': isDarkPaper(tokens.paper) ? tokens.ink : 'transparent',
    '--inv-tint': tintOf(tokens),
    // Some words are drawn faded; a pair of colours with no room for it keeps them solid.
    '--inv-fade': mayFade(tokens, 0.78) ? undefined : 1,
    // So does the paper grain: it is left off where the words have nothing to spare.
    '--inv-grain': mayGrain(tokens) ? undefined : 'none',
    '--inv-display': stack(display),
    '--inv-display-weight': weight(display),
    '--inv-display-leading': script ? 1.2 : 1,
    '--inv-text': stack(text),
    '--inv-text-weight': weight(text),
    '--inv-heading': stack(script ? text : display),
    '--inv-heading-weight': weight(script ? text : display),
  } as CSSProperties;
}

/** The design tokens of the controls, redrawn in the template's colours for the answer form. */
export function sheetStyle(tokens: ThemeTokens): CSSProperties {
  const sheet = sheetColors(tokens);
  return {
    '--color-surface': sheet.surface,
    '--color-surface-sunken': sheet.surfaceSunken,
    '--color-text-secondary': sheet.textSecondary,
    '--color-text-muted': sheet.textMuted,
    '--color-ink-hover': sheet.inkHover,
    '--color-accent-soft': sheet.accentSoft,
    '--color-control': sheet.control,
    '--color-danger': sheet.danger,
    '--color-danger-hover': sheet.dangerHover,
    '--color-danger-soft': sheet.dangerSoft,
    '--color-warn': sheet.warn,
    '--color-warn-soft': sheet.warnSoft,
  } as CSSProperties;
}

/** Everything a card reads comes from this element, wherever the card is rendered. */
export function TemplateScope({
  look,
  template,
  className,
  style,
  children,
}: {
  look: TemplateLook;
  template: InvitationTemplate;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      className={className}
      style={{ ...themeStyle(look), ...style }}
      data-template={template.key}
    >
      {children}
    </div>
  );
}

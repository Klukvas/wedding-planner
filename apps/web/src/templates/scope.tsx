import { FONT_PAIRS, FONT_WHITELIST, type FontKey } from '@wp/config/fonts';
import type { ThemeOverrides, ThemeTokens } from '@wp/core/contracts/site';
import type { CSSProperties, ReactNode } from 'react';
import { resolveTheme } from './theme';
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

function stack(key: FontKey): string {
  const font = FONT_WHITELIST.find((entry) => entry.key === key)!;
  return `'${font.family}', '${font.family} Fallback', ${font.fallback}`;
}

export function themeStyle({ tokens, display, text }: TemplateLook): CSSProperties {
  return {
    '--inv-bg': tokens.bg,
    '--inv-paper': tokens.paper,
    '--inv-ink': tokens.ink,
    '--inv-muted': tokens.inkMuted,
    '--inv-accent': tokens.accent,
    '--inv-rule': tokens.rule,
    '--inv-display': stack(display),
    '--inv-text': stack(text),
  } as CSSProperties;
}

/** Everything a card reads comes from this element, wherever the card is rendered. */
export function TemplateScope({
  look,
  template,
  className,
  children,
}: {
  look: TemplateLook;
  template: InvitationTemplate;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className} style={themeStyle(look)} data-template={template.key}>
      {children}
    </div>
  );
}

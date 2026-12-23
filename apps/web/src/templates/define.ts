import type { TemplateKey } from '@wp/core/contracts/site';
import { TEMPLATE_THEMES } from '@wp/core/site/templates';
import type { InvitationTemplate } from './types';

export function defineTemplate(
  key: TemplateKey,
  layout: InvitationTemplate['layout'],
  Card: InvitationTemplate['Card'],
  page: { readonly [name: string]: string },
): InvitationTemplate {
  const { palettes, fontPairs, slots } = TEMPLATE_THEMES[key];
  return {
    key,
    layout,
    Card,
    pageClass: page.page,
    palettes,
    tokens: palettes[0].tokens,
    fontPair: fontPairs[0],
    fontPairs,
    slots,
  };
}

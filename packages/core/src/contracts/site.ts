/**
 * Request and response contracts of the site area.
 *
 * Only the template, theme and content types live here so far. A template is a layout component
 * in the web app (`apps/web/src/templates`) plus the token set below; the couple chooses a
 * template, may override tokens and may replace texts per language. Every string is plain text:
 * it is rendered as text and never as markup.
 */
import { z } from 'zod';

/** Order follows design/system.md, section 9. A key without a registered layout renders as the default. */
export const TEMPLATE_KEYS = [
  'olive',
  'evening',
  'poster',
  'lemon',
  'letter',
  'ticket',
  'monogram',
  'photo',
] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];
export const DEFAULT_TEMPLATE: TemplateKey = 'olive';

const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

export const themeTokensSchema = z.strictObject({
  /** Page behind the card and behind the details under it. */
  bg: color,
  /** Card stock. */
  paper: color,
  ink: color,
  inkMuted: color,
  accent: color,
  /** Hairlines and frames; decorative, never the only cue. */
  rule: color,
});
export type ThemeTokens = z.infer<typeof themeTokensSchema>;

/**
 * What a couple (or the design helper) may change. The web app checks text contrast and either
 * darkens or lightens a colour until it passes, or ignores the colour overrides altogether.
 */
export const themeOverridesSchema = themeTokensSchema.partial().extend({
  /** Id from FONT_PAIRS; honoured only for pairs the chosen template declares. */
  fontPair: z.number().int().positive().optional(),
});
export type ThemeOverrides = z.infer<typeof themeOverridesSchema>;

const text = (max: number) => z.string().trim().max(max).optional();

/** Texts in one language. A missing or empty field falls back to the built-in wording. */
export const invitationTextsSchema = z.strictObject({
  /** Line above the names on the card. */
  intro: text(160),
  /** A few sentences under the greeting. */
  lead: text(600),
  /** How to reach the couple, shown once replies have closed. */
  contactLine: text(200),
});
export type InvitationTexts = z.infer<typeof invitationTextsSchema>;

export const siteContentSchema = z.strictObject({
  uk: invitationTextsSchema.optional(),
  pl: invitationTextsSchema.optional(),
  en: invitationTextsSchema.optional(),
});
export type SiteContent = z.infer<typeof siteContentSchema>;

/** The part of the wedding site a guest page needs. */
export const guestSiteSchema = z.object({
  templateKey: z.enum(TEMPLATE_KEYS),
  tokens: themeOverridesSchema.default({}),
  content: siteContentSchema.default({}),
});
export type GuestSiteDto = z.infer<typeof guestSiteSchema>;

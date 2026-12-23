/**
 * Request and response contracts of the site area.
 *
 * A template is a layout component in the web app (`apps/web/src/templates`) plus the token set
 * below; the couple chooses a template, may override tokens and may replace texts per language.
 * Every string is plain text: it is rendered as text and never as markup.
 */
import { LOCALES } from '@wp/config/locales';
import { z } from 'zod';
import { formatIban, monoJarUrl, normalizeIban } from '../site/links.js';
import {
  httpsUrlSchema,
  idSchema,
  localeSchema,
  localDateSchema,
  textSchema,
  toE164,
  versionSchema,
} from './common.js';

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
/** What remains when the `allTemplates` release flag is off. */
export const CORE_TEMPLATES: readonly TemplateKey[] = TEMPLATE_KEYS.slice(0, 4);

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

const text = (max: number) => textSchema(max).optional();

export const FAQ_LIMIT = 12;
export const faqItemSchema = z.strictObject({
  question: textSchema(160),
  answer: textSchema(800),
});
export type FaqItem = z.infer<typeof faqItemSchema>;

/** Longest value of every free text of the site, in one place for the editor's counters. */
export const TEXT_LIMITS = {
  intro: 160,
  greeting: 120,
  lead: 600,
  contactLine: 200,
  storyTitle: 80,
  story: 3000,
  dressNote: 600,
  transfer: 1000,
  lodging: 1000,
  giftNote: 400,
  shareText: 300,
} as const;
export type TextField = keyof typeof TEXT_LIMITS;

/** Texts in one language. A missing or empty field falls back to the built-in wording. */
export const invitationTextsSchema = z.strictObject({
  /** Line above the names on the card. */
  intro: text(TEXT_LIMITS.intro),
  /** Salutation of the letter layout. */
  greeting: text(TEXT_LIMITS.greeting),
  /** A few sentences under the greeting. */
  lead: text(TEXT_LIMITS.lead),
  /** How to reach the couple, shown once replies have closed. */
  contactLine: text(TEXT_LIMITS.contactLine),
  storyTitle: text(TEXT_LIMITS.storyTitle),
  story: text(TEXT_LIMITS.story),
  dressNote: text(TEXT_LIMITS.dressNote),
  transfer: text(TEXT_LIMITS.transfer),
  lodging: text(TEXT_LIMITS.lodging),
  giftNote: text(TEXT_LIMITS.giftNote),
  /** Sent along with the link in messengers and shown in the link preview. */
  shareText: text(TEXT_LIMITS.shareText),
  faq: z.array(faqItemSchema).max(FAQ_LIMIT).optional(),
});
export type InvitationTexts = z.infer<typeof invitationTextsSchema>;

export const siteContentSchema = z.strictObject({
  uk: invitationTextsSchema.optional(),
  pl: invitationTextsSchema.optional(),
  en: invitationTextsSchema.optional(),
});
export type SiteContent = z.infer<typeof siteContentSchema>;

export const SECTION_KEYS = [
  'story',
  'dresscode',
  'travel',
  'faq',
  'gallery',
  'album',
  'gift',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];
export const sectionSettingSchema = z.strictObject({
  key: z.enum(SECTION_KEYS),
  enabled: z.boolean(),
});
export type SectionSetting = z.infer<typeof sectionSettingSchema>;

export const DRESS_COLOR_LIMIT = 6;
const dressColorsSchema = z.array(color).max(DRESS_COLOR_LIMIT);

export const MEDIA_SLOTS = ['hero', 'vignette', 'background', 'monogram', 'story'] as const;
export type MediaSlot = (typeof MEDIA_SLOTS)[number];

const monoJarSchema = z
  .string()
  .trim()
  .max(200)
  .transform((value, ctx) => {
    const url = monoJarUrl(value);
    if (url) return url;
    ctx.addIssue({ code: 'custom', message: 'invalid_jar_link' });
    return z.NEVER;
  });

const ibanSchema = z
  .string()
  .max(60)
  .transform((value, ctx) => {
    const iban = normalizeIban(value);
    if (iban) return formatIban(iban);
    ctx.addIssue({ code: 'custom', message: 'invalid_iban' });
    return z.NEVER;
  });

// BLIK is a Polish system, so a number without a prefix is read as Polish.
const blikSchema = z
  .string()
  .trim()
  .max(32)
  .transform((value, ctx) => {
    const phone = toE164(value, 'PL');
    if (phone) return phone;
    ctx.addIssue({ code: 'custom', message: 'invalid_phone' });
    return z.NEVER;
  });

export const giftSchema = z.strictObject({
  monoJarUrl: monoJarSchema.optional(),
  blikPhone: blikSchema.optional(),
  bank: z
    .strictObject({
      recipient: textSchema(120, 2),
      iban: ibanSchema,
      bankName: text(80),
      /** What to write in the transfer title. */
      title: text(120),
    })
    .optional(),
});
export type Gift = z.infer<typeof giftSchema>;

const share = z.number().min(0).max(1);

/** A point of a picture: shares of its width from the left and of its height from the top. */
export const focusSchema = z.strictObject({ x: share, y: share });
export type Focus = z.infer<typeof focusSchema>;

export const siteImageSchema = z.strictObject({
  id: z.string(),
  /** Address without the size: append "/{width}.{format}". */
  src: z.string(),
  width: z.number(),
  height: z.number(),
  widths: z.array(z.number()),
  alt: z.string(),
  /** Chosen by the couple; without it `focusOf` picks a default. */
  focus: focusSchema.optional(),
});
export type SiteImage = z.infer<typeof siteImageSchema>;

export const siteMediaSchema = z.strictObject({
  slots: z.partialRecord(z.enum(MEDIA_SLOTS), siteImageSchema),
  gallery: z.array(siteImageSchema),
});
export type SiteMediaDto = z.infer<typeof siteMediaSchema>;

/** Branding of the organiser's studio; filled by whoever resolves it, absent otherwise. */
/** A link guests are sent to: nothing that signs in, nothing that points inside a network. */
export const albumUrlSchema = httpsUrlSchema.refine((value) => {
  const url = URL.parse(value);
  if (!url || url.username || url.password) return false;
  const host = url.hostname.replace(/\.$/, '');
  const address = host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host);
  return !address && host.includes('.') && !/\.(localhost|local|internal)$/.test(host);
});

export const siteBrandSchema = z.strictObject({
  name: z.string(),
  logoUrl: z.string().optional(),
  website: z.string().optional(),
  /** The studio's accent, used where the couple chose none. */
  accentColor: z.string().optional(),
  poweredBy: z.boolean().optional(),
});
export type SiteBrand = z.infer<typeof siteBrandSchema>;

/** The part of the wedding site a guest page needs. */
export const guestSiteSchema = z.object({
  templateKey: z.enum(TEMPLATE_KEYS),
  tokens: themeOverridesSchema.default({}),
  content: siteContentSchema.default({}),
  /** False until the couple publishes the site: the invitation alone is shown. */
  published: z.boolean().default(false),
  sections: z.array(sectionSettingSchema).default([]),
  dressColors: dressColorsSchema.default([]),
  media: siteMediaSchema.default({ slots: {}, gallery: [] }),
  photoAlbumUrl: z.string().nullable().default(null),
  gift: giftSchema.nullable().default(null),
  envelope: z.boolean().default(true),
  watermark: z.boolean().default(false),
  brand: siteBrandSchema.optional(),
});
export type GuestSiteDto = z.infer<typeof guestSiteSchema>;

export const siteUpdateSchema = z.strictObject({
  /** As last read; a stale one is refused so a partner's change is not lost. */
  version: versionSchema,
  templateKey: z.enum(TEMPLATE_KEYS).optional(),
  tokens: themeOverridesSchema.optional(),
  /** Replaces all texts. */
  content: siteContentSchema.optional(),
  sections: z.array(sectionSettingSchema).max(SECTION_KEYS.length).optional(),
  dressColors: dressColorsSchema.optional(),
  gift: giftSchema.nullable().optional(),
  photoAlbumUrl: albumUrlSchema.nullable().optional(),
  envelopeEnabled: z.boolean().optional(),
  /** File ids; null empties a slot. Slots not named are kept. */
  slots: z.partialRecord(z.enum(MEDIA_SLOTS), idSchema.nullable()).optional(),
  /** The whole gallery in its order; pictures left out are removed. */
  gallery: z
    .array(
      z
        // The editor hands a picture back as it read it. The point travels in `focus`: taken
        // from here, a screen that had not seen a partner's choice would undo it.
        .strictObject({ id: idSchema, alt: textSchema(160), focus: focusSchema.optional() })
        .transform(({ id, alt }) => ({ id, alt })),
    )
    .optional(),
  /** The chosen point of photographs the site shows, by file id. Those not named keep theirs. */
  focus: z.record(idSchema, focusSchema).optional(),
});
export type SiteUpdateInput = z.input<typeof siteUpdateSchema>;

export const sitePublishSchema = z.strictObject({ published: z.boolean() });

export const siteUploadSchema = z.object({
  /** "gallery" adds to the gallery; a slot name replaces what the slot shows. */
  target: z.enum([...MEDIA_SLOTS, 'gallery']),
});

export const siteMediaParamsSchema = z.object({
  fileId: idSchema,
  name: z.string().regex(/^(\d{2,4})\.(avif|webp)$/),
});

export const siteEventSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(['ceremony', 'banquet', 'afterparty', 'second_day', 'other']),
  title: z.partialRecord(localeSchema, z.string()).nullable(),
  date: localDateSchema,
  startTime: z.string(),
  endTime: z.string().nullable(),
  venueName: z.string().nullable(),
  address: z.string().nullable(),
  mapUrl: z.string().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  dressCode: z.partialRecord(localeSchema, z.string()).nullable(),
  description: z.partialRecord(localeSchema, z.string()).nullable(),
});
export type SiteEventDto = z.infer<typeof siteEventSchema>;

/** Everything the cabinet needs to edit the invitation and draw its preview. */
export const siteEditorSchema = z.strictObject({
  version: z.number(),
  templateKey: z.enum(TEMPLATE_KEYS),
  tokens: themeOverridesSchema,
  content: siteContentSchema,
  sections: z.array(sectionSettingSchema),
  dressColors: dressColorsSchema,
  gift: giftSchema.nullable(),
  photoAlbumUrl: z.string().nullable(),
  envelopeEnabled: z.boolean(),
  publishedAt: z.string().nullable(),
  media: siteMediaSchema,
  watermark: z.boolean(),
  brand: siteBrandSchema.optional(),
  wedding: z.strictObject({
    publicId: z.string(),
    partner1Name: z.string(),
    partner2Name: z.string(),
    date: z.string(),
    city: z.string(),
    timezone: z.string(),
    locales: z.array(z.enum(LOCALES)),
    defaultLocale: localeSchema,
    deadline: z.string().nullable(),
  }),
  events: z.array(siteEventSchema),
  /** First names of one household, so the preview greets real people. */
  sampleGuests: z.array(z.string()),
  templates: z.array(z.enum(TEMPLATE_KEYS)),
});
export type SiteEditorDto = z.infer<typeof siteEditorSchema>;

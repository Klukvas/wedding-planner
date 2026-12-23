import {
  DEFAULT_TEMPLATE,
  giftSchema,
  MEDIA_SLOTS,
  siteContentSchema,
  sectionSettingSchema,
  TEMPLATE_KEYS,
  themeOverridesSchema,
  type Gift,
  type MediaSlot,
  type SectionSetting,
  type SiteContent,
  type TemplateKey,
  type ThemeOverrides,
} from '@wp/core/contracts/site';
import { normalizeSections } from '@wp/core/site/sections';
import type { WeddingSite } from '@wp/db';
import { z } from 'zod';

const media = z.object({
  slots: z.partialRecord(z.enum(MEDIA_SLOTS), z.string()).catch({}),
  gallery: z.array(z.object({ id: z.string(), alt: z.string() })).catch([]),
});
const content = z.object({
  texts: siteContentSchema.catch({}),
  sections: z.array(sectionSettingSchema).catch([]),
  dressColors: z.array(z.string()).catch([]),
});

export interface StoredSite {
  version: number;
  templateKey: TemplateKey;
  tokens: ThemeOverrides;
  texts: SiteContent;
  sections: SectionSetting[];
  dressColors: string[];
  slots: Partial<Record<MediaSlot, string>>;
  gallery: { id: string; alt: string }[];
  gift: Gift | null;
  photoAlbumUrl: string | null;
  envelopeEnabled: boolean;
  publishedAt: Date | null;
}

/**
 * Reads the JSON columns defensively: a value an older release wrote must never break the
 * guest page, it only falls back to the default. A wedding without a row reads as untouched.
 */
export function readSite(row: WeddingSite | null): StoredSite {
  const { texts, sections, dressColors } = content.parse({
    texts: {},
    sections: [],
    dressColors: [],
    ...(row?.content as object | undefined),
  });
  const { slots, gallery } = media.parse({
    slots: {},
    gallery: [],
    ...(row?.media as object | undefined),
  });
  const key = TEMPLATE_KEYS.find((k) => k === row?.templateKey) ?? DEFAULT_TEMPLATE;
  return {
    version: row?.version ?? 0,
    templateKey: key,
    tokens: themeOverridesSchema.catch({}).parse(row?.tokens ?? {}),
    texts,
    sections: normalizeSections(sections),
    dressColors,
    slots,
    gallery,
    gift: giftSchema
      .nullable()
      .catch(null)
      .parse(row?.gift ?? null),
    photoAlbumUrl: row?.photoAlbumUrl ?? null,
    envelopeEnabled: row?.envelopeEnabled ?? true,
    publishedAt: row?.publishedAt ?? null,
  };
}

import { z } from 'zod';
import type { Section } from '../policy.js';
import {
  currencySchema,
  idSchema,
  localDateSchema,
  localeSchema,
  nameSchema,
  timezoneSchema,
} from './common.js';

export const createWeddingSchema = z
  .object({
    partner1Name: nameSchema,
    partner2Name: nameSchema,
    date: localDateSchema,
    city: nameSchema,
    timezone: timezoneSchema,
    currency: currencySchema,
    locales: z.array(localeSchema).min(1).max(3),
    defaultLocale: localeSchema,
  })
  .refine((value) => value.locales.includes(value.defaultLocale), {
    path: ['defaultLocale'],
    message: 'default_locale_not_enabled',
  })
  .refine((value) => new Set(value.locales).size === value.locales.length, {
    path: ['locales'],
    message: 'duplicate_locale',
  });
export const weddingParamsSchema = z.object({ weddingId: idSchema });

export type CreateWeddingInput = z.input<typeof createWeddingSchema>;

export interface WeddingSummaryDto {
  id: string;
  publicId: string;
  partner1Name: string;
  partner2Name: string;
  date: string;
  city: string;
  timezone: string;
  currency: z.infer<typeof currencySchema>;
  locales: z.infer<typeof localeSchema>[];
  defaultLocale: z.infer<typeof localeSchema>;
  rsvpDeadline: string | null;
  archived: boolean;
  role: 'couple' | 'helper' | 'studio';
}

export interface WeddingDto extends WeddingSummaryDto {
  plan: {
    key: 'couple_free' | 'couple_full';
    source: 'purchase' | 'studio' | 'studio_grace' | 'unlink_grace' | 'free';
  };
  /** Sections the caller may open and whether each is writable; mirrors core/policy. */
  access: Partial<Record<Section, { write: boolean; delete: boolean }>>;
}

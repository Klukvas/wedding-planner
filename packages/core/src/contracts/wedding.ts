import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import { suggestForCity } from '../guests/cities.js';
import type { Section } from '../policy.js';
import { isArchived, isLocalDate, isTimezone } from '../time.js';
import {
  currencySchema,
  idSchema,
  localDateSchema,
  localeSchema,
  nameSchema,
  timezoneSchema,
} from './common.js';
import { EVENT_KINDS, eventInputSchema, localizedSchema } from './events.js';
import { eventCountersSchema, guestTotalsSchema } from './guests.js';
import { feedEntrySchema } from './rsvp.js';
import type { BrandDto } from './studio.js';

export { CITIES, suggestForCity } from '../guests/cities.js';

export const createWeddingSchema = z
  .object({
    partner1Name: nameSchema,
    partner2Name: nameSchema,
    date: localDateSchema,
    city: nameSchema,
    /** Suggested from the city when omitted. */
    timezone: timezoneSchema.optional(),
    currency: currencySchema.optional(),
    locales: z.array(localeSchema).min(1).max(3),
    defaultLocale: localeSchema,
    events: z.array(eventInputSchema).max(LIMITS.maxEventsPerWedding).default([]),
  })
  .refine((value) => value.locales.includes(value.defaultLocale), {
    path: ['defaultLocale'],
    message: 'default_locale_not_enabled',
  })
  .refine((value) => new Set(value.locales).size === value.locales.length, {
    path: ['locales'],
    message: 'duplicate_locale',
  })
  .transform((value) => {
    const suggested = suggestForCity(value.city, value.defaultLocale);
    return {
      ...value,
      timezone: value.timezone ?? suggested.timezone,
      currency: value.currency ?? suggested.currency,
    };
  })
  // Such a wedding would be read-only from its first moment.
  .refine(
    ({ date, timezone }) =>
      !isLocalDate(date) || !isTimezone(timezone) || !isArchived(date, timezone, new Date()),
    { path: ['date'], message: 'date_archived' },
  );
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
  /** The linked organiser, if any. */
  studio: { id: string; name: string } | null;
  brand: BrandDto;
}

export const updateWeddingSchema = z.object({
  partner1Name: nameSchema.optional(),
  partner2Name: nameSchema.optional(),
  date: localDateSchema.optional(),
  city: nameSchema.optional(),
  timezone: timezoneSchema.optional(),
  currency: currencySchema.optional(),
  locales: z
    .array(localeSchema)
    .min(1)
    .max(3)
    .refine((value) => new Set(value).size === value.length, 'duplicate_locale')
    .optional(),
  defaultLocale: localeSchema.optional(),
  rsvpDeadline: localDateSchema.nullable().optional(),
  finderEnabled: z.boolean().optional(),
  finderDaysBefore: z.number().int().min(0).max(30).optional(),
  finderDaysAfter: z.number().int().min(0).max(30).optional(),
});
export type UpdateWeddingInput = z.input<typeof updateWeddingSchema>;

/** Date correction has its own route because it stays allowed on an archived wedding. */
export const rescheduleWeddingSchema = z.strictObject({
  date: localDateSchema,
  timezone: timezoneSchema.optional(),
});
export type RescheduleWeddingInput = z.input<typeof rescheduleWeddingSchema>;

export const weddingSettingsSchema = z.strictObject({
  partner1Name: z.string(),
  partner2Name: z.string(),
  date: z.string(),
  city: z.string(),
  timezone: z.string(),
  currency: currencySchema,
  locales: z.array(localeSchema),
  defaultLocale: localeSchema,
  rsvpDeadline: z.string().nullable(),
  finderEnabled: z.boolean(),
  finderDaysBefore: z.number(),
  finderDaysAfter: z.number(),
});
export type WeddingSettingsDto = z.infer<typeof weddingSettingsSchema>;

export const CHECKLIST_KEYS = [
  'events',
  'guests',
  'deadline',
  'invitation',
  'send',
  'responses',
  'seating',
] as const;

export const overviewSchema = z.strictObject({
  /** Days from today in the wedding timezone; negative once the day has passed. */
  daysLeft: z.number(),
  rsvpDeadline: z.string().nullable(),
  deadlinePassed: z.boolean(),
  checklist: z.array(
    z.strictObject({
      key: z.enum(CHECKLIST_KEYS),
      done: z.boolean(),
      /** Progress where the step is countable. */
      count: z.number().nullable(),
      total: z.number().nullable(),
    }),
  ),
  totals: guestTotalsSchema,
  events: z.array(
    eventCountersSchema.extend({
      kind: z.enum(EVENT_KINDS),
      title: localizedSchema(80).nullable(),
      date: z.string(),
      startTime: z.string(),
    }),
  ),
  /** Empty for callers without access to guests. */
  latest: z.array(feedEntrySchema),
});
export type OverviewDto = z.infer<typeof overviewSchema>;

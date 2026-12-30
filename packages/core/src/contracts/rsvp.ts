import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import { MAX_PLUS_ONES } from '../guests/import-types.js';
import { idSchema, localeSchema, nameSchema, textSchema, versionSchema } from './common.js';
import { DISH_KINDS, EVENT_KINDS, localizedSchema } from './events.js';
import { ageGroupSchema, dietaryTextSchema, rsvpStatusSchema } from './guests.js';
import { guestSiteSchema } from './site.js';
import { brandSchema } from './studio.js';

const publicId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const guestParamsPublicSchema = z.object({ publicId });

const answerSchema = z.object({
  eventId: idSchema,
  status: z.enum(['attending', 'declined']),
  menuOptionId: idSchema.nullable().optional(),
});

const personAnswers = {
  responses: z.array(answerSchema).max(50),
  ageGroup: ageGroupSchema.optional(),
  needsTransfer: z.boolean().optional(),
  needsLodging: z.boolean().optional(),
  /** Omitted keeps what is stored; withdrawal has its own endpoint. */
  dietary: z
    .object({
      text: dietaryTextSchema,
      consent: z.boolean(),
      /** The text that was on the screen, in the reply's `locale`; an older page omits it. */
      consentVersion: z.string().max(40).optional(),
    })
    .optional(),
};

/** Sent with every guest change, so a page left over from another family cannot write. */
const guestMutation = {
  householdPublicId: publicId,
  householdVersion: versionSchema,
};

export const submitRsvpSchema = z.object({
  ...guestMutation,
  idempotencyKey: textSchema(64, 8),
  /** Language of the form, recorded with a dietary consent. */
  locale: localeSchema,
  guests: z
    .array(
      z.object({
        guestId: idSchema,
        /** Only a companion named by the household can be renamed. */
        firstName: nameSchema.optional(),
        lastName: textSchema(80).optional(),
        ...personAnswers,
      }),
    )
    .max(LIMITS.maxHouseholdSize),
  plusOnes: z
    .array(
      z.object({
        firstName: nameSchema,
        lastName: textSchema(80).optional(),
        ...personAnswers,
      }),
    )
    .max(MAX_PLUS_ONES)
    .default([]),
  /** Omitted keeps the stored message; an empty string removes it. */
  message: textSchema(1000).optional(),
});
export const withdrawDietarySchema = z.object({ ...guestMutation, guestId: idSchema });
/** A companion the household added earlier and now takes back. */
export const removePlusOneSchema = z.object({ ...guestMutation, guestId: idSchema });
export const openedSchema = z.object({ householdPublicId: publicId });

/** Answers entered by the couple or their team for a household. */
export const setResponsesSchema = z.object({
  /** The household's version as last read, so a newer answer from the guest is not lost. */
  householdVersion: versionSchema,
  guests: z
    .array(
      z.object({
        guestId: idSchema,
        responses: z
          .array(
            z.object({
              eventId: idSchema,
              status: rsvpStatusSchema,
              menuOptionId: idSchema.nullable().optional(),
            }),
          )
          .min(1)
          .max(50),
      }),
    )
    .min(1)
    .max(LIMITS.maxHouseholdSize),
});

const guestMenuOption = z.strictObject({
  id: z.string(),
  label: localizedSchema(120),
  description: localizedSchema(500).nullable(),
  kind: z.enum(DISH_KINDS),
  isChildMenu: z.boolean(),
});

export const guestViewSchema = z.strictObject({
  publicId: z.string(),
  householdPublicId: z.string(),
  householdVersion: z.number(),
  householdName: z.string(),
  /**
   * A studio team takes part, so the dietary text names it. Optional because an older API
   * leaves it out; a missing value counts as connected.
   */
  studioConnected: z.boolean().optional(),
  wedding: z.strictObject({
    partner1Name: z.string(),
    partner2Name: z.string(),
    date: z.string(),
    city: z.string(),
    timezone: z.string(),
    locales: z.array(localeSchema),
    defaultLocale: localeSchema,
  }),
  locale: localeSchema,
  /** "contact_couple" once the reply date has passed. */
  answers: z.enum(['open', 'contact_couple']),
  deadline: z.string().nullable(),
  respondedAt: z.string().nullable(),
  plusOnes: z.strictObject({ allowed: z.number(), remaining: z.number() }),
  events: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(EVENT_KINDS),
      title: localizedSchema(80).nullable(),
      date: z.string(),
      startTime: z.string(),
      endTime: z.string().nullable(),
      venueName: z.string().nullable(),
      address: z.string().nullable(),
      mapUrl: z.string().nullable(),
      latitude: z.number().nullable(),
      longitude: z.number().nullable(),
      dressCode: localizedSchema(300).nullable(),
      description: localizedSchema(2000).nullable(),
      menu: z.array(guestMenuOption),
    }),
  ),
  guests: z.array(
    z.strictObject({
      id: z.string(),
      firstName: z.string(),
      lastName: z.string(),
      ageGroup: ageGroupSchema,
      isPlusOne: z.boolean(),
      needsTransfer: z.boolean(),
      needsLodging: z.boolean(),
      /** The text itself is never sent back: links get forwarded. */
      hasDietary: z.boolean(),
      responses: z.array(
        z.strictObject({
          eventId: z.string(),
          status: rsvpStatusSchema,
          menuOptionId: z.string().nullable(),
        }),
      ),
    }),
  ),
  message: z.string().nullable(),
  /** Template, texts and wedding site; absent means the built-in defaults. */
  site: guestSiteSchema.optional(),
  brand: brandSchema,
});
export type GuestViewDto = z.infer<typeof guestViewSchema>;

export const personalLinkSchema = z.strictObject({ url: z.string() });
export type PersonalLinkDto = z.infer<typeof personalLinkSchema>;

/** What a link preview may show before any personal link was opened. */
export const publicWeddingSchema = z.strictObject({
  partner1Name: z.string(),
  partner2Name: z.string(),
  date: z.string(),
  locales: z.array(localeSchema),
  defaultLocale: localeSchema,
  /** Only what a link preview and the neutral page need: no photos, gift or texts of the site. */
  site: guestSiteSchema.optional(),
  brand: brandSchema,
});
export type PublicWeddingDto = z.infer<typeof publicWeddingSchema>;

export const CHANGE_FIELDS = [
  'status',
  'dish',
  'transfer',
  'lodging',
  'name',
  'ageGroup',
  'dietary',
  'message',
  'plusOne',
] as const;

export const responseChangeSchema = z.strictObject({
  guestId: z.string().nullable(),
  guestName: z.string().nullable(),
  eventId: z.string().nullable(),
  field: z.enum(CHANGE_FIELDS),
  /**
   * For dietary and message the content is never recorded: `to` is "changed", or "withdrawn"
   * when the consent for a dietary note was taken back.
   */
  from: z.string().nullable(),
  to: z.string().nullable(),
});
export type ResponseChange = z.infer<typeof responseChangeSchema>;

export const feedEntrySchema = z.strictObject({
  seq: z.number(),
  createdAt: z.string(),
  actorType: z.enum(['user', 'guest', 'system']),
  householdId: z.string(),
  householdName: z.string(),
  changes: z.array(responseChangeSchema),
});
export type FeedEntryDto = z.infer<typeof feedEntrySchema>;

export const feedSchema = z.strictObject({
  entries: z.array(feedEntrySchema),
  /** Pass as "before" for older entries; null at the end. */
  nextBefore: z.number().nullable(),
  /** Entries newer than the caller's last visit; null for studio staff. */
  unread: z.number().nullable(),
  events: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(EVENT_KINDS),
      title: localizedSchema(80).nullable(),
    }),
  ),
  dishes: z.array(z.strictObject({ id: z.string(), label: localizedSchema(120) })),
});
export type FeedDto = z.infer<typeof feedSchema>;

export const feedQuerySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export type SubmitRsvpInput = z.input<typeof submitRsvpSchema>;
export type RemovePlusOneInput = z.input<typeof removePlusOneSchema>;
export type WithdrawDietaryInput = z.input<typeof withdrawDietarySchema>;
export type SetResponsesInput = z.input<typeof setResponsesSchema>;

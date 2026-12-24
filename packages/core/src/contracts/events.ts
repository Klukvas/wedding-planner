import { z } from 'zod';
import {
  httpsUrlSchema,
  idSchema,
  localDateSchema,
  localTimeSchema,
  textSchema,
} from './common.js';

export const EVENT_KINDS = ['ceremony', 'banquet', 'afterparty', 'second_day', 'other'] as const;
export const DISH_KINDS = ['meat', 'fish', 'vegetarian', 'vegan', 'other'] as const;

/** Text per language; a missing or empty one falls back in the interface. */
export const localizedSchema = (max: number) =>
  z.strictObject({
    uk: textSchema(max).optional(),
    pl: textSchema(max).optional(),
    en: textSchema(max).optional(),
  });
export type LocalizedText = z.infer<ReturnType<typeof localizedSchema>>;

const someText = (value: LocalizedText) => Object.values(value).some(Boolean);

const text = (max: number) => textSchema(max).nullable().optional();

export const eventInputSchema = z.object({
  kind: z.enum(EVENT_KINDS),
  title: localizedSchema(80).nullable().optional(),
  /** Defaults to the wedding date. */
  date: localDateSchema.optional(),
  startTime: localTimeSchema,
  endTime: localTimeSchema.nullable().optional(),
  venueName: text(160),
  address: text(300),
  mapUrl: httpsUrlSchema.nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  dressCode: localizedSchema(300).nullable().optional(),
  description: localizedSchema(2000).nullable().optional(),
});
export const createEventSchema = eventInputSchema.extend({
  /** Invites every household already on the list. */
  inviteAll: z.boolean().default(false),
});
export const updateEventSchema = eventInputSchema.partial();
export const reorderEventsSchema = z.object({ eventIds: z.array(idSchema).min(1).max(50) });

export const menuOptionInputSchema = z.object({
  label: localizedSchema(120).refine(someText, 'label_required'),
  description: localizedSchema(500).nullable().optional(),
  kind: z.enum(DISH_KINDS).default('other'),
  isChildMenu: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});
export const updateMenuOptionSchema = z.object({
  label: localizedSchema(120).refine(someText, 'label_required').optional(),
  description: localizedSchema(500).nullable().optional(),
  kind: z.enum(DISH_KINDS).optional(),
  isChildMenu: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});

export const eventParamsSchema = z.object({ weddingId: idSchema, eventId: idSchema });
export const menuParamsSchema = eventParamsSchema.extend({ optionId: idSchema });
export const confirmQuerySchema = z.object({
  confirm: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

export const menuOptionSchema = z.strictObject({
  id: z.string(),
  label: localizedSchema(120),
  description: localizedSchema(500).nullable(),
  kind: z.enum(DISH_KINDS),
  isChildMenu: z.boolean(),
  sortOrder: z.number(),
});
export type MenuOptionDto = z.infer<typeof menuOptionSchema>;

export const eventSchema = z.strictObject({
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
  sortOrder: z.number(),
  menu: z.array(menuOptionSchema),
  invitedHouseholds: z.number(),
  answeredGuests: z.number(),
  seatedGuests: z.number(),
});
export type EventDto = z.infer<typeof eventSchema>;

export const eventListSchema = z.strictObject({ events: z.array(eventSchema) });
export type EventListDto = z.infer<typeof eventListSchema>;

/** `details` of confirmation_required when an event or a dish would take data with it. */
export interface EventDeletionImpact {
  answers: number;
  seats: number;
  households: number;
  floorPlan: boolean;
}

export type CreateEventInput = z.input<typeof createEventSchema>;
export type UpdateEventInput = z.input<typeof updateEventSchema>;
export type MenuOptionInput = z.input<typeof menuOptionInputSchema>;

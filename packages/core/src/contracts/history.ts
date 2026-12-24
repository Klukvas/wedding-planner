/** Everything that happened to one household, newest first. */
import { z } from 'zod';
import { idSchema } from './common.js';
import { DELIVERY_PURPOSES, DELIVERY_STATUSES } from './delivery.js';
import { EVENT_KINDS, localizedSchema } from './events.js';
import { DELIVERY_CHANNELS } from './invites.js';
import { responseChangeSchema } from './rsvp.js';

export const LINK_EVENTS = ['issued', 'revoked', 'opened'] as const;

export const REGROUP_EVENTS = ['split', 'splitFrom', 'merged'] as const;

export const householdHistoryQuerySchema = z.object({
  /** "nextBefore" of the previous page. */
  before: z
    .string()
    .regex(/^[a-z]+:[A-Za-z0-9-]{1,64}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

const entry = { id: z.string(), at: z.string() };

export const historyEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...entry,
    kind: z.literal('response'),
    actorType: z.enum(['user', 'guest', 'system']),
    /** Null for the household itself. */
    byName: z.string().nullable(),
    changes: z.array(responseChangeSchema),
  }),
  z.strictObject({
    ...entry,
    kind: z.literal('delivery'),
    channel: z.enum(DELIVERY_CHANNELS),
    purpose: z.enum(DELIVERY_PURPOSES),
    status: z.enum(DELIVERY_STATUSES),
    errorCode: z.string().nullable(),
    /** Null for automatic reminders. */
    byName: z.string().nullable(),
  }),
  z.strictObject({ ...entry, kind: z.literal('link'), event: z.enum(LINK_EVENTS) }),
  z.strictObject({
    ...entry,
    kind: z.literal('regroup'),
    /** 'split': people left this household; 'splitFrom': it was made of them. */
    event: z.enum(REGROUP_EVENTS),
    otherName: z.string(),
    /** How many people moved. */
    guests: z.number(),
    byName: z.string().nullable(),
  }),
]);
export type HistoryEntryDto = z.infer<typeof historyEntrySchema>;

export const householdHistorySchema = z.strictObject({
  householdId: idSchema,
  entries: z.array(historyEntrySchema),
  /** Pass as "before" for older entries; null at the end. */
  nextBefore: z.string().nullable(),
  events: z.array(
    z.strictObject({
      id: z.string(),
      kind: z.enum(EVENT_KINDS),
      title: localizedSchema(80).nullable(),
    }),
  ),
  dishes: z.array(z.strictObject({ id: z.string(), label: localizedSchema(120) })),
});
export type HouseholdHistoryDto = z.infer<typeof householdHistorySchema>;

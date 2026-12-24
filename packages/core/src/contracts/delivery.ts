import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import { idSchema, localeSchema } from './common.js';
import { LINK_STATUSES } from './guests.js';
import { DELIVERY_CHANNELS } from './invites.js';

export const DELIVERY_PURPOSES = ['invitation', 'reminder'] as const;
export const DELIVERY_STATUSES = ['marked', 'queued', 'sent', 'failed'] as const;
export const SEND_FILTERS = ['all', 'not_sent', 'sent', 'opened', 'answered'] as const;
export type SendFilter = (typeof SEND_FILTERS)[number];
export const SKIP_REASONS = [
  'no_email',
  'opted_out',
  'revoked',
  /** An e-mail of this purpose is waiting or left a few minutes ago. */
  'already_queued',
  'answered',
  /** The reply date is over, so there is nothing to remind about. */
  'deadline_passed',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

const householdIds = z
  .array(idSchema)
  .min(1)
  .max(LIMITS.maxGuestsPerWedding)
  .transform((ids) => [...new Set(ids)]);

export const sendBoardQuerySchema = z.object({
  filter: z.enum(SEND_FILTERS).default('all'),
  /** Chooses the wording of the ready links. */
  purpose: z.enum(DELIVERY_PURPOSES).default('invitation'),
});
export const bulkMarkSentSchema = z.object({
  householdIds,
  channel: z.enum(DELIVERY_CHANNELS),
  purpose: z.enum(DELIVERY_PURPOSES).default('invitation'),
});
export const sendEmailSchema = z.object({
  householdIds,
  purpose: z.enum(DELIVERY_PURPOSES).default('invitation'),
});
export const deliveryHistoryQuerySchema = z.object({
  householdId: idSchema.optional(),
  /** "nextBefore" of the previous page. */
  before: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const channelLinksSchema = z.strictObject({
  telegram: z.string(),
  whatsapp: z.string(),
  viber: z.string(),
  /** Text and link for the clipboard. */
  copy: z.string(),
  /** Argument of navigator.share(). */
  share: z.strictObject({ title: z.string(), text: z.string(), url: z.string() }),
});

const skipped = z.array(z.strictObject({ householdId: z.string(), reason: z.enum(SKIP_REASONS) }));

export const sendRowSchema = z.strictObject({
  householdId: z.string(),
  name: z.string(),
  guestNames: z.array(z.string()),
  preferredLocale: localeSchema.nullable(),
  /** Language of the texts and e-mails. */
  locale: localeSchema,
  linkStatus: z.enum(LINK_STATUSES),
  sentAt: z.string().nullable(),
  firstOpenedAt: z.string().nullable(),
  lastOpenedAt: z.string().nullable(),
  respondedAt: z.string().nullable(),
  /** Contacts are null without access to guests. */
  phoneE164: z.string().nullable(),
  email: z.string().nullable(),
  emailOptedOut: z.boolean(),
  /** State of the latest e-mail of the asked purpose. */
  emailStatus: z.enum(DELIVERY_STATUSES).nullable(),
  lastDelivery: z
    .strictObject({
      channel: z.enum(DELIVERY_CHANNELS),
      purpose: z.enum(DELIVERY_PURPOSES),
      status: z.enum(DELIVERY_STATUSES),
      createdAt: z.string(),
    })
    .nullable(),
  /** null without an active link, or for callers who may not see it. */
  url: z.string().nullable(),
  text: z.string().nullable(),
  links: channelLinksSchema.nullable(),
});
export type SendRowDto = z.infer<typeof sendRowSchema>;

export const sendBoardSchema = z.strictObject({
  filter: z.enum(SEND_FILTERS),
  purpose: z.enum(DELIVERY_PURPOSES),
  /** Over all households, whatever the filter. */
  counts: z.strictObject({
    all: z.number(),
    not_sent: z.number(),
    sent: z.number(),
    opened: z.number(),
    answered: z.number(),
  }),
  households: z.array(sendRowSchema),
});
export type SendBoardDto = z.infer<typeof sendBoardSchema>;

export const bulkMarkResultSchema = z.strictObject({ marked: z.number(), skipped });
export type BulkMarkResultDto = z.infer<typeof bulkMarkResultSchema>;

export const sendEmailResultSchema = z.strictObject({ queued: z.number(), skipped });
export type SendEmailResultDto = z.infer<typeof sendEmailResultSchema>;

export const deliveryHistorySchema = z.strictObject({
  entries: z.array(
    z.strictObject({
      id: z.string(),
      householdId: z.string(),
      householdName: z.string(),
      channel: z.enum(DELIVERY_CHANNELS),
      purpose: z.enum(DELIVERY_PURPOSES),
      status: z.enum(DELIVERY_STATUSES),
      locale: localeSchema.nullable(),
      errorCode: z.string().nullable(),
      createdAt: z.string(),
      /** Null for automatic reminders. */
      byName: z.string().nullable(),
    }),
  ),
  /** Pass as "before" for older entries; null at the end. */
  nextBefore: z.string().nullable(),
});
export type DeliveryHistoryDto = z.infer<typeof deliveryHistorySchema>;

export type BulkMarkSentInput = z.input<typeof bulkMarkSentSchema>;
export type SendEmailInput = z.input<typeof sendEmailSchema>;

import { z } from 'zod';
import { idSchema, localeSchema } from './common.js';
import { LINK_STATUSES } from './guests.js';

export const DELIVERY_CHANNELS = [
  'telegram',
  'whatsapp',
  'viber',
  'copy',
  'share',
  'email',
] as const;

export const markSentSchema = z.object({
  channel: z.enum(DELIVERY_CHANNELS),
  purpose: z.enum(['invitation', 'reminder']).default('invitation'),
  locale: localeSchema.optional(),
});
export const exchangeTokenSchema = z.object({ token: z.string().min(1).max(64) });
export const householdLinkParamsSchema = z.object({ weddingId: idSchema, householdId: idSchema });

export const inviteLinkSchema = z.strictObject({
  householdId: z.string(),
  status: z.enum(LINK_STATUSES),
  /** null without an active link, or for callers who may only look. */
  url: z.string().nullable(),
  sentAt: z.string().nullable(),
  firstOpenedAt: z.string().nullable(),
  lastOpenedAt: z.string().nullable(),
  respondedAt: z.string().nullable(),
  lastChannel: z.enum(DELIVERY_CHANNELS).nullable(),
});
export type InviteLinkDto = z.infer<typeof inviteLinkSchema>;

export const sendListSchema = z.strictObject({
  households: z.array(
    inviteLinkSchema.extend({
      name: z.string(),
      phoneE164: z.string().nullable(),
      email: z.string().nullable(),
      preferredLocale: localeSchema.nullable(),
      guestNames: z.array(z.string()),
    }),
  ),
});
export type SendListDto = z.infer<typeof sendListSchema>;

export const issueAllResultSchema = z.strictObject({ issued: z.number() });
export type IssueAllResultDto = z.infer<typeof issueAllResultSchema>;

/** Answer of the token exchange; the session cookies come with it. */
export const guestSessionSchema = z.strictObject({
  publicId: z.string(),
  householdPublicId: z.string(),
  locale: localeSchema,
});
export type GuestSessionDto = z.infer<typeof guestSessionSchema>;

export type MarkSentInput = z.input<typeof markSentSchema>;

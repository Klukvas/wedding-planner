import { z } from 'zod';
import { localeSchema } from './common.js';

/** Categories of optional e-mail; "all" mutes every one of them. */
export const NOTIFICATION_CATEGORIES = ['all', 'digest', 'deadline', 'payments'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];
export const DIGEST_FREQUENCIES = ['daily', 'few_hours'] as const;
export type DigestFrequency = (typeof DIGEST_FREQUENCIES)[number];

export const notificationPreferencesSchema = z.strictObject({
  /** False mutes every optional e-mail whatever the other switches say. */
  all: z.boolean(),
  digest: z.boolean(),
  digestFrequency: z.enum(DIGEST_FREQUENCIES),
  deadline: z.boolean(),
  payments: z.boolean(),
});
export type NotificationPreferencesDto = z.infer<typeof notificationPreferencesSchema>;
export const updatePreferencesSchema = notificationPreferencesSchema.partial();
export type UpdatePreferencesInput = z.input<typeof updatePreferencesSchema>;

export const unsubscribeParamsSchema = z.object({ token: z.string().min(1).max(120) });

export const unsubscribeSchema = z.strictObject({
  /** A household stops getting invitation and reminder e-mails; a user one category. */
  kind: z.enum(['household', 'user']),
  category: z.enum(NOTIFICATION_CATEGORIES).nullable(),
  locale: localeSchema,
  unsubscribed: z.boolean(),
});
export type UnsubscribeDto = z.infer<typeof unsubscribeSchema>;

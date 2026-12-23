import { z } from 'zod';
import { localeSchema } from './common.js';
import { channelLinksSchema } from './delivery.js';

/** Why the family got no reminder by e-mail. */
export const MANUAL_REASONS = ['no_email', 'opted_out', 'email_failed', 'not_emailed'] as const;

export const reminderBoardSchema = z.strictObject({
  deadline: z.string().nullable(),
  schedule: z.array(
    z.strictObject({
      daysBefore: z.number(),
      date: z.string(),
      /** Instant of the reminder: 10:00 in the wedding's timezone. */
      at: z.string(),
      reached: z.boolean(),
    }),
  ),
  /** Households that got an invitation and have not replied. */
  unanswered: z.number(),
  /** Of those, reminded by e-mail since the latest reached date. */
  emailed: z.number(),
  /**
   * Everyone not actually reminded by e-mail, to be reached by messenger. Revoked and answered
   * households never appear.
   */
  households: z.array(
    z.strictObject({
      householdId: z.string(),
      name: z.string(),
      guestNames: z.array(z.string()),
      locale: localeSchema,
      reason: z.enum(MANUAL_REASONS),
      /** Latest reminder of any channel since the latest reached date. */
      remindedAt: z.string().nullable(),
      phoneE164: z.string().nullable(),
      url: z.string().nullable(),
      text: z.string().nullable(),
      links: channelLinksSchema.nullable(),
    }),
  ),
});
export type ReminderBoardDto = z.infer<typeof reminderBoardSchema>;

/** When optional mail may leave, in the wedding's wall-clock time. */
import { DateTime } from 'luxon';
import { resolveLocal, todayIn, type LocalTime } from '../time.js';

/** Notifications about a date go out from 10:00, and never at night. */
export function isMailDaytime(now: Date, timezone: string): boolean {
  const { hour } = DateTime.fromJSDate(now, { zone: timezone });
  return hour >= 10 && hour < 21;
}

const DIGEST_HOURS: Record<'daily' | 'few_hours', LocalTime[]> = {
  daily: ['09:00'],
  few_hours: ['09:00', '13:00', '17:00', '21:00'],
};

/**
 * The digest a recipient is due at `now`, named by its local slot; null during the night. The
 * slot closes the window of what the digest reports, so a retry renders the same message.
 */
export function digestSlot(
  now: Date,
  timezone: string,
  frequency: 'daily' | 'few_hours',
): Date | null {
  const { hour } = DateTime.fromJSDate(now, { zone: timezone });
  if (hour >= 22) return null;
  const today = todayIn(timezone, now);
  const reached = DIGEST_HOURS[frequency]
    .map((time) => resolveLocal(today, time, timezone))
    .filter((at) => at.getTime() <= now.getTime());
  return reached.at(-1) ?? null;
}

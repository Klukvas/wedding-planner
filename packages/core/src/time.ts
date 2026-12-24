import { LIMITS } from '@wp/config/limits';
import { DateTime, IANAZone } from 'luxon';

/** Wall-clock calendar date, YYYY-MM-DD, meaningful only together with a wedding timezone. */
export type LocalDate = string;
/** Wall-clock time, HH:mm. */
export type LocalTime = string;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const isLocalTime = (value: string): boolean => TIME_RE.test(value);
export const isTimezone = (value: string): boolean => IANAZone.isValidZone(value);

export function isLocalDate(value: string): boolean {
  return DATE_RE.test(value) && DateTime.fromISO(value, { zone: 'utc' }).isValid;
}

function parseDate(date: LocalDate): DateTime {
  const parsed = DateTime.fromISO(date, { zone: 'utc' });
  if (!DATE_RE.test(date) || !parsed.isValid) throw new RangeError(`Invalid date: ${date}`);
  return parsed;
}

/** Database `date` columns come back as midnight UTC. */
export const fromDbDate = (value: Date): LocalDate => value.toISOString().slice(0, 10);
export const toDbDate = (date: LocalDate): Date => parseDate(date).toJSDate();

export const addDays = (date: LocalDate, days: number): LocalDate =>
  parseDate(date).plus({ days }).toISODate()!;

export const addMonths = (date: LocalDate, months: number): LocalDate =>
  parseDate(date).plus({ months }).toISODate()!;

export const todayIn = (timezone: string, now: Date): LocalDate =>
  DateTime.fromJSDate(now, { zone: timezone }).toISODate()!;

/**
 * Converts wedding wall-clock time to an instant. A time skipped by a DST jump moves forward
 * by the size of the gap; a repeated time takes its first occurrence.
 */
export function resolveLocal(date: LocalDate, time: LocalTime, timezone: string): Date {
  if (!TIME_RE.test(time)) throw new RangeError(`Invalid time: ${time}`);
  if (!isTimezone(timezone)) throw new RangeError(`Invalid timezone: ${timezone}`);
  const day = parseDate(date);
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const local = DateTime.fromObject(
    { year: day.year, month: day.month, day: day.day, hour, minute },
    { zone: timezone },
  );
  const [first] = local.getPossibleOffsets().sort((a, b) => a.toMillis() - b.toMillis());
  return (first ?? local).toJSDate();
}

/** Last millisecond of a local day; deadlines include the whole day. */
export function endOfLocalDay(date: LocalDate, timezone: string): Date {
  return new Date(resolveLocal(addDays(date, 1), '00:00', timezone).getTime() - 1);
}

export function isDeadlinePassed(deadline: LocalDate | null, timezone: string, now: Date): boolean {
  return deadline !== null && now.getTime() > endOfLocalDay(deadline, timezone).getTime();
}

export interface Reminder {
  daysBefore: number;
  /** Local date the reminder belongs to; part of the idempotency key. */
  date: LocalDate;
  at: Date;
}

export function reminderSchedule(
  deadline: LocalDate,
  timezone: string,
  offsets: readonly number[] = LIMITS.reminderDaysBeforeDeadline,
  hour: number = LIMITS.reminderLocalHour,
): Reminder[] {
  const time = `${String(hour).padStart(2, '0')}:00`;
  return offsets.map((daysBefore) => {
    const date = addDays(deadline, -daysBefore);
    return { daysBefore, date, at: resolveLocal(date, time, timezone) };
  });
}

/**
 * The one reminder a household should get now, if any: only the latest threshold reached, so
 * an outage or a late import never sends a backlog. A threshold that passed before the deadline
 * was set, or before the household received its invitation, is skipped.
 */
export function dueReminder(
  deadline: LocalDate,
  timezone: string,
  deadlineSetAt: Date,
  householdSentAt: Date | null,
  now: Date,
): Reminder | null {
  if (isDeadlinePassed(deadline, timezone, now)) return null;
  const latest = reminderSchedule(deadline, timezone)
    .filter((r) => r.at.getTime() <= now.getTime())
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  const floor = Math.max(deadlineSetAt.getTime(), householdSentAt?.getTime() ?? 0);
  return latest && latest.at.getTime() >= floor ? latest : null;
}

/** A wedding is read-only once more than `days` days have passed since its date. */
export function isArchived(
  weddingDate: LocalDate,
  timezone: string,
  now: Date,
  days: number = LIMITS.archiveAfterDays,
): boolean {
  return todayIn(timezone, now) > addDays(weddingDate, days);
}

export const isActiveWedding = (weddingDate: LocalDate, timezone: string, now: Date): boolean =>
  !isArchived(weddingDate, timezone, now);

export function isFinderOpen(
  eventDates: readonly LocalDate[],
  timezone: string,
  now: Date,
  daysBefore: number = LIMITS.finderDaysBefore,
  daysAfter: number = LIMITS.finderDaysAfter,
): boolean {
  const today = todayIn(timezone, now);
  return eventDates.some(
    (date) => today >= addDays(date, -daysBefore) && today <= addDays(date, daysAfter),
  );
}

export function retentionPurgeDate(weddingDate: LocalDate): LocalDate {
  return addMonths(weddingDate, LIMITS.retentionMonths);
}

/**
 * Zone label for viewers outside the wedding timezone, e.g. "GMT+3". Always the offset: the
 * platform's short names are abbreviations in some locales and offsets in others, and one list
 * of events would then mix "EEST" with "GMT+3".
 */
export function zoneLabel(at: Date, timezone: string): string {
  const { offset } = DateTime.fromJSDate(at, { zone: timezone });
  const size = Math.abs(offset);
  const minutes = size % 60 ? `:${String(size % 60).padStart(2, '0')}` : '';
  return `GMT${offset < 0 ? '-' : '+'}${Math.floor(size / 60)}${minutes}`;
}

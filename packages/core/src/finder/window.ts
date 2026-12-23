/** When "find your table" answers: a few days around each event, counted in wedding time. */
import { addDays, todayIn, type LocalDate } from '../time.js';

export type FinderState = 'open' | 'not_yet' | 'ended';

export interface FinderWindow {
  daysBefore: number;
  daysAfter: number;
}

export function finderState<E extends { date: LocalDate }>(
  events: readonly E[],
  timezone: string,
  now: Date,
  { daysBefore, daysAfter }: FinderWindow,
): { state: FinderState; open: E[]; opensOn: LocalDate | null } {
  const today = todayIn(timezone, now);
  const open = events.filter(
    ({ date }) => today >= addDays(date, -daysBefore) && today <= addDays(date, daysAfter),
  );
  if (open.length > 0) return { state: 'open', open, opensOn: null };
  const upcoming = events
    .map(({ date }) => addDays(date, -daysBefore))
    .filter((start) => start > today)
    .sort()[0];
  return { state: upcoming ? 'not_yet' : 'ended', open, opensOn: upcoming ?? null };
}

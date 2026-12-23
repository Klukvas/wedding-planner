import { isArchived, isDeadlinePassed, type LocalDate } from '../time.js';

export interface AnswerWindow {
  deadline: LocalDate | null;
  weddingDate: LocalDate;
  timezone: string;
  now: Date;
}

/** Guests may answer until the end of the deadline day in the wedding's own timezone. */
export function answersOpen({ deadline, weddingDate, timezone, now }: AnswerWindow): boolean {
  if (isArchived(weddingDate, timezone, now)) return false;
  return !isDeadlinePassed(deadline, timezone, now);
}

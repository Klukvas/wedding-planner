/**
 * The day plan of one event. Times are wall-clock minutes counted from 00:00 of the event date,
 * so an item after midnight (dayOffset 1) stays behind the banquet, not before the ceremony.
 */

export interface ScheduledItem {
  id: string;
  /** HH:mm */
  startTime: string;
  dayOffset: number;
  durationMin: number | null;
  sortOrder: number;
}

export interface TimeChange {
  id: string;
  startTime: string;
  dayOffset: number;
  sortOrder: number;
}

export const DAY_MINUTES = 24 * 60;
export const MAX_DAY_OFFSET = 2;
const LAST_MINUTE = (MAX_DAY_OFFSET + 1) * DAY_MINUTES - 1;

export function minuteOf(item: Pick<ScheduledItem, 'startTime' | 'dayOffset'>): number {
  const [hours, minutes] = item.startTime.split(':').map(Number) as [number, number];
  return item.dayOffset * DAY_MINUTES + hours * 60 + minutes;
}

export function timeOfMinute(minute: number): { startTime: string; dayOffset: number } {
  const dayOffset = Math.floor(minute / DAY_MINUTES);
  const rest = minute - dayOffset * DAY_MINUTES;
  const pad = (value: number) => String(value).padStart(2, '0');
  return { startTime: `${pad(Math.floor(rest / 60))}:${pad(rest % 60)}`, dayOffset };
}

export function sortSchedule<T extends ScheduledItem>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) => minuteOf(a) - minuteOf(b) || a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1),
  );
}

/** Pairs that run at the same time. An item without a duration only marks a moment. */
export function overlaps<T extends ScheduledItem>(items: readonly T[]): [T, T][] {
  const sorted = sortSchedule(items);
  const found: [T, T][] = [];
  sorted.forEach((first, i) => {
    const end = minuteOf(first) + (first.durationMin ?? 0);
    for (const second of sorted.slice(i + 1)) {
      if (minuteOf(second) >= end) break;
      found.push([first, second]);
    }
  });
  return found;
}

/**
 * Moves an item and everything after it by the same number of minutes. Null when a time would
 * leave the days the plan can hold.
 */
export function shiftFrom(
  items: readonly ScheduledItem[],
  fromId: string,
  minutes: number,
): TimeChange[] | null {
  const sorted = sortSchedule(items);
  const from = sorted.findIndex((item) => item.id === fromId);
  if (from < 0) return null;
  const changes: TimeChange[] = [];
  for (const item of sorted.slice(from)) {
    const minute = minuteOf(item) + minutes;
    if (minute < 0 || minute > LAST_MINUTE) return null;
    changes.push({ id: item.id, sortOrder: item.sortOrder, ...timeOfMinute(minute) });
  }
  return changes;
}

/**
 * A new order of the same items. Each position keeps the pause that preceded it, and the items
 * carry their own durations, so buffers survive. No item starts before the one ahead of it.
 * Null when the ids are not exactly the items of the plan or a time would leave the plan.
 */
export function reorder(
  items: readonly ScheduledItem[],
  orderedIds: readonly string[],
): TimeChange[] | null {
  const sorted = sortSchedule(items);
  const byId = new Map(sorted.map((item) => [item.id, item]));
  if (orderedIds.length !== sorted.length || new Set(orderedIds).size !== sorted.length) {
    return null;
  }
  const pauses = sorted.map((item, i) => {
    const before = sorted[i - 1];
    if (!before) return 0;
    return minuteOf(item) - minuteOf(before) - (before.durationMin ?? 0);
  });
  const changes: TimeChange[] = [];
  let start = 0;
  let end = 0;
  for (const [i, id] of orderedIds.entries()) {
    const item = byId.get(id);
    if (!item) return null;
    // A negative pause is an overlap that was there before; it is kept, not repaired. Longer
    // than the item now ahead, it would undo the new order.
    const minute = i === 0 ? minuteOf(sorted[0]!) : Math.max(start, end + pauses[i]!);
    if (minute > LAST_MINUTE) return null;
    start = minute;
    end = minute + (item.durationMin ?? 0);
    changes.push({ id, sortOrder: i, ...timeOfMinute(minute) });
  }
  return changes;
}

/** Earlier than this, a time before the start reads as the night after, not the morning of. */
const NIGHT_ENDS = '06:00';

/** The day a new item most likely belongs to, given when its event begins. */
export function defaultDayOffset(startTime: string, eventStart: string): number {
  return startTime && startTime < NIGHT_ENDS && startTime < eventStart ? 1 : 0;
}

export { contactPhone, sameResponsible } from './contacts.js';
export * from './share.js';

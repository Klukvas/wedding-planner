/** How stored items are shown, to the couple and to whoever holds a shared link. */
import type { TimelineEntryDto, ZoneDto } from '@wp/core/contracts/timeline';
import { addDays, fromDbDate, resolveLocal, zoneLabel } from '@wp/core/time';
import type { Event, TimelineItem } from '@wp/db';

export function zoneOf(event: Pick<Event, 'date'>, timezone: string): ZoneDto {
  const date = fromDbDate(event.date);
  const noon = resolveLocal(date, '12:00', timezone);
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return {
    timezone,
    offsetMinutes: (Date.UTC(year, month - 1, day, 12) - noon.getTime()) / 60_000,
    label: zoneLabel(noon, timezone),
  };
}

/** Picks the fields one by one, so a new column is never shared by accident. */
export function entry(
  item: Pick<TimelineItem, Exclude<keyof TimelineEntryDto, 'startsAt'>>,
  event: Pick<Event, 'date'>,
  timezone: string,
): TimelineEntryDto {
  const day = addDays(fromDbDate(event.date), item.dayOffset);
  return {
    startTime: item.startTime,
    dayOffset: item.dayOffset,
    durationMin: item.durationMin,
    title: item.title,
    description: item.description,
    responsible: item.responsible,
    location: item.location,
    startsAt: resolveLocal(day, item.startTime, timezone).toISOString(),
  };
}

export const EVENT_ORDER = [
  { sortOrder: 'asc' },
  { date: 'asc' },
  { startTime: 'asc' },
  { id: 'asc' },
] as const;

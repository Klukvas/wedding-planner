import { addDays, resolveLocal } from '@wp/core/time';

const DEFAULT_HOURS = 2;

export interface CalendarEntry {
  uid: string;
  title: string;
  start: Date;
  end: Date;
  location: string;
  url: string;
}

/** Wall-clock times of an event as instants; an end before the start belongs to the next day. */
export function eventInstants(
  event: { date: string; startTime: string; endTime: string | null },
  timezone: string,
): { start: Date; end: Date } {
  const start = resolveLocal(event.date, event.startTime, timezone);
  if (!event.endTime) {
    return { start, end: new Date(start.getTime() + DEFAULT_HOURS * 3_600_000) };
  }
  const day = event.endTime <= event.startTime ? addDays(event.date, 1) : event.date;
  return { start, end: resolveLocal(day, event.endTime, timezone) };
}

/** UTC form of an instant, unambiguous in every calendar application. */
export const utcStamp = (at: Date): string => at.toISOString().replace(/[-:]|\.\d{3}/g, '');

const escape = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');

/** RFC 5545 limits a line to 75 octets; continuation lines start with a space. */
function fold(line: string): string {
  const encoder = new TextEncoder();
  let out = '';
  let size = 0;
  for (const char of line) {
    const width = encoder.encode(char).length;
    if (size + width > 75) {
      out += '\r\n ';
      size = 1;
    }
    out += char;
    size += width;
  }
  return out;
}

export function icsFile(entry: CalendarEntry, now: Date): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//wedding//invitation//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${entry.uid}`,
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART:${utcStamp(entry.start)}`,
    `DTEND:${utcStamp(entry.end)}`,
    `SUMMARY:${escape(entry.title)}`,
    ...(entry.location ? [`LOCATION:${escape(entry.location)}`] : []),
    `URL:${entry.url}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}

export function googleCalendarUrl(entry: CalendarEntry): string {
  const query = new URLSearchParams({
    action: 'TEMPLATE',
    text: entry.title,
    dates: `${utcStamp(entry.start)}/${utcStamp(entry.end)}`,
    location: entry.location,
  });
  return `https://calendar.google.com/calendar/render?${query}`;
}

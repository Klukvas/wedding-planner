import { randomUUID } from 'node:crypto';
import type { TestApp } from './harness.js';

/**
 * A second event and items with descriptions and places, in the schema of b559a4c.
 * Raw SQL on purpose: the same rows produced `legacy-day.txt` with the code of b559a4c.
 */
export async function addLegacyDay(t: TestApp, weddingId: string, eventId: string) {
  const ceremony = randomUUID();
  await t.db.$executeRaw`
    INSERT INTO "Event" ("id", "weddingId", "kind", "title", "date", "startTime", "sortOrder", "updatedAt")
    VALUES (${ceremony}, ${weddingId}, 'ceremony', '{"uk":"Розпис","en":"Vows"}'::jsonb, '2030-06-14', '11:00', 1, now())`;
  const items: [string, string, number, number | null, string, string | null, string | null][] = [
    [eventId, '16:00', 0, null, 'Welcome', null, null],
    [eventId, '17:30', 0, 90, 'Dinner', 'Three courses\nand toasts', 'Main hall, 2nd floor'],
    [eventId, '00:30', 1, 15, 'Fireworks', 'Over the river', 'Terrace'],
    [ceremony, '11:00', 0, 30, 'Vows', 'Short and simple', 'Garden arch'],
    [ceremony, '12:00', 0, null, 'Photos', '«Сім’я» first', 'Old town'],
  ];
  for (const [event, start, dayOffset, duration, title, description, location] of items) {
    await t.db.$executeRaw`
      INSERT INTO "TimelineItem" ("id", "weddingId", "eventId", "startTime", "dayOffset", "durationMin", "title", "description", "responsible", "location", "updatedAt")
      VALUES (${randomUUID()}, ${weddingId}, ${event}, ${start}, ${dayOffset}, ${duration}, ${title}, ${description}, 'Host', ${location}, now())`;
  }
}

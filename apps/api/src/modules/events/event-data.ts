import type { eventInputSchema } from '@wp/core/contracts/events';
import { fromDbDate, toDbDate, type LocalDate } from '@wp/core/time';
import { Prisma, type Event, type MenuOption } from '@wp/db';
import type { MenuOptionDto } from '@wp/core/contracts/events';
import type { LocalizedText } from '@wp/core/contracts/events';
import type { z } from 'zod';

type EventInput = z.output<typeof eventInputSchema>;

/** Prisma wants an explicit marker to empty a JSON column. */
export const json = (value: LocalizedText | null | undefined) =>
  value === null ? Prisma.DbNull : value;

export function newEventData(input: EventInput, weddingDate: LocalDate, sortOrder: number) {
  const { date, title, dressCode, description, ...fields } = input;
  return {
    ...fields,
    date: toDbDate(date ?? weddingDate),
    title: json(title),
    dressCode: json(dressCode),
    description: json(description),
    sortOrder,
  };
}

const localized = (value: Prisma.JsonValue) => (value ?? null) as LocalizedText | null;

export const toMenuOption = (option: MenuOption): MenuOptionDto => ({
  id: option.id,
  label: option.label as LocalizedText,
  description: localized(option.description),
  kind: option.kind,
  isChildMenu: option.isChildMenu,
  sortOrder: option.sortOrder,
});

/** The fields shared by the organizer and guest views of an event. */
export const eventFields = (event: Event) => ({
  id: event.id,
  kind: event.kind,
  title: localized(event.title),
  date: fromDbDate(event.date),
  startTime: event.startTime,
  endTime: event.endTime,
  venueName: event.venueName,
  address: event.address,
  mapUrl: event.mapUrl,
  latitude: event.latitude,
  longitude: event.longitude,
  dressCode: localized(event.dressCode),
  description: localized(event.description),
});

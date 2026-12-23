/** Request and response contracts of the day timeline. */
import type { BrandDto } from './studio.js';
import { z } from 'zod';
import type { Locale } from '@wp/config/locales';
import { MAX_DAY_OFFSET } from '../timeline/index.js';
import { idSchema, localTimeSchema, textSchema } from './common.js';

const item = {
  startTime: localTimeSchema,
  /** 1 for times after midnight of the event date. */
  dayOffset: z.number().int().min(0).max(MAX_DAY_OFFSET),
  durationMin: z.number().int().min(1).max(1440).nullable(),
  title: textSchema(160, 1),
  description: textSchema(2000).nullable(),
  responsible: textSchema(120).nullable(),
  location: textSchema(160).nullable(),
};

export const createTimelineItemSchema = z.strictObject({
  eventId: idSchema,
  startTime: item.startTime,
  dayOffset: item.dayOffset.default(0),
  durationMin: item.durationMin.optional(),
  title: item.title,
  description: item.description.optional(),
  responsible: item.responsible.optional(),
  location: item.location.optional(),
});

export const updateTimelineItemSchema = z
  .strictObject({
    ...item,
    /** Move everything after this item by as much as this item moves. */
    shiftFollowing: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).some((key) => key !== 'shiftFollowing'), {
    message: 'empty_patch',
  });

export const shiftTimelineSchema = z.strictObject({
  itemId: idSchema,
  minutes: z
    .number()
    .int()
    .min(-1440)
    .max(1440)
    .refine((value) => value !== 0, 'zero'),
});

export const reorderTimelineSchema = z.strictObject({
  eventId: idSchema,
  itemIds: z.array(idSchema).min(1).max(200),
});

export const createShareSchema = z.strictObject({
  /** Who the link is for, e.g. "Photographer". */
  label: textSchema(80, 1),
  /** Omitted or null shares every event. */
  eventId: idSchema.nullable().optional(),
});

export const timelineParamsSchema = z.object({ weddingId: idSchema });
export const timelineItemParamsSchema = timelineParamsSchema.extend({ itemId: idSchema });
export const shareParamsSchema = timelineParamsSchema.extend({ shareId: idSchema });
export const publicShareParamsSchema = z.object({ token: z.string().max(64) });

export interface ZoneDto {
  timezone: string;
  /** Offset of the wedding zone on that date, minutes east of UTC. */
  offsetMinutes: number;
  /** Short label such as "GMT+3", for viewers in another zone. */
  label: string;
}

export interface TimelineEntryDto {
  startTime: string;
  dayOffset: number;
  durationMin: number | null;
  title: string;
  description: string | null;
  responsible: string | null;
  location: string | null;
  /** The instant, for comparing with the viewer's clock. */
  startsAt: string;
}

export interface TimelineItemDto extends TimelineEntryDto {
  id: string;
  eventId: string;
  sortOrder: number;
}

export interface TimelineEventDto {
  id: string;
  kind: string;
  title: Partial<Record<Locale, string>> | null;
  date: string;
  zone: ZoneDto;
}

export interface TimelineDto {
  events: (TimelineEventDto & {
    items: TimelineItemDto[];
    /** Items that run at the same time; `sameResponsible` is the likelier mistake. */
    overlaps: { itemIds: [string, string]; sameResponsible: boolean }[];
  })[];
  included: boolean;
  canWrite: boolean;
}

export interface TimelineShareDto {
  id: string;
  eventId: string | null;
  label: string;
  /** null once revoked, and for callers who may only look. */
  url: string | null;
  createdAt: string;
  revokedAt: string | null;
}

/** What someone with the link sees: the plan of the day and nothing else of the wedding. */
export interface PublicTimelineDto {
  /** Who runs the wedding: the studio's mark while its plan includes branding. */
  brand: BrandDto;
  partner1Name: string;
  partner2Name: string;
  locales: Locale[];
  defaultLocale: Locale;
  events: (Omit<TimelineEventDto, 'id'> & { items: TimelineEntryDto[] })[];
}

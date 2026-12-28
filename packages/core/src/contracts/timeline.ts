/** Request and response contracts of the day timeline. */
import type { BrandDto } from './studio.js';
import { z } from 'zod';
import type { Locale } from '@wp/config/locales';
import { LIMITS } from '@wp/config/limits';
import type { DayContactRole } from './day-contacts.js';
import {
  MAX_DAY_OFFSET,
  TIMELINE_SHARE_ROLES,
  TIMELINE_SHARE_BLOCKS,
  validShareSelection,
  type TimelineShareBlock,
  type TimelineShareRole,
} from '../timeline/index.js';
import { idSchema, localTimeSchema, textSchema } from './common.js';

const item = {
  startTime: localTimeSchema,
  /** 1 for times after midnight of the event date. */
  dayOffset: z.number().int().min(0).max(MAX_DAY_OFFSET),
  durationMin: z.number().int().min(1).max(1440).nullable(),
  title: textSchema(160, 1),
  description: textSchema(2000).nullable(),
  responsibleContactId: idSchema.nullable(),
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
  responsibleContactId: item.responsibleContactId.optional(),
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

export type { TimelineShareBlock, TimelineShareRole };
const shareFields = {
  role: z.enum(TIMELINE_SHARE_ROLES),
  blocks: z.array(z.enum(TIMELINE_SHARE_BLOCKS)).min(1).max(TIMELINE_SHARE_BLOCKS.length),
  /** Who the link is for, e.g. "Photographer". */
  label: textSchema(80, 1),
  /** Omitted or null shares every event. */
  eventId: idSchema.nullable().optional(),
};

export const previewShareSchema = z
  .strictObject({
    ...shareFields,
    contactIds: z.array(idSchema).max(LIMITS.maxDayContactsPerWedding),
  })
  .refine(({ blocks, contactIds }) => validShareSelection(blocks, contactIds), 'invalid_selection');

export const createShareSchema = previewShareSchema.safeExtend({
  requestId: z.uuid(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});

export type RoleShareDraft = z.infer<typeof previewShareSchema>;
export type CreateShareInput = z.infer<typeof createShareSchema>;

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
  responsibleContact: { id: string; name: string } | null;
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
  /** Cabinet permissions independent of the paid creation feature. */
  access: 'write' | 'revoke' | 'read';
  eventId: string | null;
  label: string;
  role: TimelineShareRole | null;
  blocks: TimelineShareBlock[] | null;
  timezone: string;
  expiresAt: string | null;
  status: 'active' | 'expired' | 'revoked' | 'unavailable';
  contactCount: number;
  /** Only active links and only for writers. */
  url: string | null;
  createdAt: string;
  revokedAt: string | null;
}

/** What someone with the link sees: the plan of the day and nothing else of the wedding. */
export interface LegacyPublicTimelineDto {
  /** Who runs the wedding: the studio's mark while its plan includes branding. */
  brand: BrandDto;
  partner1Name: string;
  partner2Name: string;
  locales: Locale[];
  defaultLocale: Locale;
  events: (Omit<TimelineEventDto, 'id'> & { items: TimelineEntryDto[] })[];
}

type PublicEventSummary = Pick<TimelineEventDto, 'kind' | 'title' | 'date'>;

export interface PublicAddressDto extends PublicEventSummary {
  venueName: string | null;
  address: string | null;
  mapUrl: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface PublicDayContactDto {
  name: string;
  role: DayContactRole;
  company: string | null;
  phoneE164: string | null;
  callFor: string | null;
  event?: PublicEventSummary;
  arrivalTime?: string | null;
}

export interface PublicRoleEntryDto extends Omit<TimelineEntryDto, 'responsible' | 'location'> {
  responsible?: string;
  location?: string | null;
}

export interface PublicRoleEventDto extends PublicEventSummary {
  zone: ZoneDto;
  items: PublicRoleEntryDto[];
}

export interface PublicRoleTimelineDto extends Omit<LegacyPublicTimelineDto, 'events'> {
  role: TimelineShareRole;
  events?: PublicRoleEventDto[];
  addresses?: PublicAddressDto[];
  contacts?: PublicDayContactDto[];
}

export type PublicTimelineDto = LegacyPublicTimelineDto | PublicRoleTimelineDto;

export interface SharePreviewDto {
  view: PublicRoleTimelineDto;
  timezone: string;
  expiresAt: string;
  fingerprint: string;
}

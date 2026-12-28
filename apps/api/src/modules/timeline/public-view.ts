import { hashToken } from '@wp/core/tokens';
import { httpsUrlSchema } from '@wp/core/contracts/common';
import { localizedSchema, type LocalizedText } from '@wp/core/contracts/events';
import type {
  LegacyPublicTimelineDto,
  PublicDayContactDto,
  PublicRoleEntryDto,
  PublicRoleTimelineDto,
  RoleShareDraft,
} from '@wp/core/contracts/timeline';
import { AppError } from '@wp/core/errors';
import { addDays, fromDbDate, resolveLocal } from '@wp/core/time';
import { sortSchedule } from '@wp/core/timeline';
import type { Event } from '@wp/db';
import { weddingBrand, type BrandContext } from '../studios/brand.js';
import { visibleContacts } from './contact-view.js';
import { requireLiveScope, shareCalendar } from './share-state.js';
import { entry, EVENT_ORDER, zoneOf } from './view.js';

type Selection =
  | { role: null; eventId: string | null }
  | (Pick<RoleShareDraft, 'role' | 'blocks' | 'eventId'> &
      ({ contactIds: string[]; fingerprint?: string } | { shareId: string }));

const itemFields = {
  id: true,
  eventId: true,
  sortOrder: true,
  startTime: true,
  dayOffset: true,
  durationMin: true,
  title: true,
  description: true,
} as const;

const titleSchema = localizedSchema(80);

function summary(
  event: Pick<Event, 'kind' | 'title' | 'date'>,
  { locales }: Pick<PublicRoleTimelineDto, 'locales'>,
) {
  const values = titleSchema.safeParse(event.title).data;
  const title: LocalizedText = {};
  for (const locale of locales) {
    const value = values?.[locale];
    if (value) title[locale] = value;
  }
  return {
    kind: event.kind,
    title: Object.keys(title).length ? title : null,
    date: fromDbDate(event.date),
  };
}

/** The caller keeps lookup, calendar, branding and recipient data in one snapshot. */
export async function buildPublicTimeline(
  context: BrandContext,
  weddingId: string,
  selection: Selection,
  now: Date,
) {
  const { db } = context;
  const { eventId } = selection;
  const calendar = await shareCalendar(db, weddingId, eventId);
  const { timezone } = calendar;
  const mode =
    'fingerprint' in selection ? 'create' : 'contactIds' in selection ? 'draft' : 'public';
  const end = selection.role ? requireLiveScope(calendar, eventId, now, mode) : null;
  const wedding = await db.wedding.findUniqueOrThrow({
    where: { id: weddingId },
    select: { partner1Name: true, partner2Name: true, locales: true, defaultLocale: true },
  });
  const base = {
    brand: await weddingBrand(context, weddingId),
    partner1Name: wedding.partner1Name,
    partner2Name: wedding.partner2Name,
    locales: wedding.locales,
    defaultLocale: wedding.defaultLocale,
  };
  const addresses = selection.role !== null && selection.blocks.includes('addresses');
  const events = await db.event.findMany({
    where: { weddingId, id: eventId ?? undefined },
    orderBy: [...EVENT_ORDER],
    select: {
      id: true,
      kind: true,
      title: true,
      date: true,
      venueName: addresses,
      address: addresses,
      mapUrl: addresses,
      latitude: addresses,
      longitude: addresses,
    },
  });
  const scope = { weddingId, eventId: { in: events.map((event) => event.id) } };
  if (selection.role === null) {
    const items = await db.timelineItem.findMany({
      where: scope,
      select: { ...itemFields, responsible: true, location: true },
    });
    return {
      expiresAt: null,
      view: {
        ...base,
        events: events.map((event) => ({
          kind: event.kind,
          title: event.title as LocalizedText | null,
          date: fromDbDate(event.date),
          zone: zoneOf(event, timezone),
          items: sortSchedule(items.filter((item) => item.eventId === event.id)).map((item) =>
            entry(item, event, timezone),
          ),
        })),
      } satisfies LegacyPublicTimelineDto,
    } as const;
  }

  const view: PublicRoleTimelineDto = { ...base, role: selection.role };
  const names = new Map<string, string>();
  if (selection.blocks.includes('contacts')) {
    const picked = await db.dayContact.findMany({
      where: {
        ...visibleContacts(weddingId),
        ...('contactIds' in selection
          ? { id: { in: selection.contactIds } }
          : { shares: { some: { shareId: selection.shareId, share: { weddingId } } } }),
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        role: true,
        company: true,
        phoneE164: true,
        callFor: true,
        eventId: true,
        arrivalTime: true,
      },
    });
    if ('contactIds' in selection && picked.length !== selection.contactIds.length) {
      throw new AppError(mode === 'create' ? 'stale_version' : 'not_found');
    }
    if (!picked.length && selection.blocks.every((block) => block === 'contacts')) {
      throw new AppError('token_invalid');
    }
    if (picked.length) {
      view.contacts = picked.map((row) => {
        names.set(row.id, row.name);
        const contact: PublicDayContactDto = {
          name: row.name,
          role: row.role,
          company: row.company,
          phoneE164: row.phoneE164,
          callFor: row.callFor,
        };
        const event = events.find((event) => event.id === row.eventId);
        if (event) {
          contact.event = summary(event, wedding);
          contact.arrivalTime = row.arrivalTime;
        }
        return contact;
      });
    }
  }
  if (addresses) {
    view.addresses = events.map((event) => {
      const mapUrl = httpsUrlSchema.safeParse(event.mapUrl).data ?? null;
      const useCoordinates = !mapUrl && event.latitude !== null && event.longitude !== null;
      return {
        ...summary(event, wedding),
        venueName: event.venueName,
        address: event.address,
        mapUrl,
        latitude: useCoordinates ? event.latitude : null,
        longitude: useCoordinates ? event.longitude : null,
      };
    });
  }
  if (selection.blocks.includes('timeline')) {
    const items = await db.timelineItem.findMany({
      where: scope,
      select: { ...itemFields, location: addresses, responsibleContactId: names.size > 0 },
    });
    view.events = events.map((event) => ({
      ...summary(event, wedding),
      zone: zoneOf(event, timezone),
      items: sortSchedule(items.filter((item) => item.eventId === event.id)).map((item) => {
        const day = addDays(fromDbDate(event.date), item.dayOffset);
        const projected: PublicRoleEntryDto = {
          startTime: item.startTime,
          dayOffset: item.dayOffset,
          durationMin: item.durationMin,
          title: item.title,
          description: item.description,
          startsAt: resolveLocal(day, item.startTime, timezone).toISOString(),
        };
        if (addresses) projected.location = item.location;
        const name = item.responsibleContactId && names.get(item.responsibleContactId);
        if (name) projected.responsible = name;
        return projected;
      }),
    }));
  }
  const expiresAt = end!.toISOString();
  // Bind scope and identities too, even if two contacts happen to display identical details.
  const fingerprint = hashToken(
    JSON.stringify({
      weddingId,
      eventId: eventId ?? null,
      contactIds: [...names.keys()].sort(),
      expiresAt,
      view,
    }),
  );
  if ('fingerprint' in selection && selection.fingerprint !== fingerprint) {
    throw new AppError('stale_version');
  }
  return { view, fingerprint, expiresAt, calendar };
}

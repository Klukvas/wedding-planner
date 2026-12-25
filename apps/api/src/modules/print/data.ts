/** Loads what a document shows. Who may see it was decided before the export was queued. */
import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@wp/config/locales';
import type { LocalizedText } from '@wp/core/contracts/events';
import type { ElementDto } from '@wp/core/contracts/floor';
import type { SeatAssignmentDto } from '@wp/core/contracts/seating';
import { readHallParts } from '@wp/core/floor';
import { sortSchedule } from '@wp/core/timeline';
import { fromDbDate, resolveLocal, zoneLabel } from '@wp/core/time';
import type { Db, Event } from '@wp/db';
import { DB } from '../../infra/tokens.js';
import type { EventData, HallSnapshot, PrintData } from '../../print/compose.js';
import type { TimelineDocumentEvent } from '../../print/documents/timeline.js';
import { formatDate } from '../../print/html.js';
import { printStrings, type PrintStrings } from '../../print/strings.js';

const localized = (value: unknown, locale: Locale): string => {
  const words = (value ?? {}) as LocalizedText;
  return words[locale] || words.uk || words.pl || words.en || '';
};

const subtitle = (event: Event, locale: Locale, strings: PrintStrings): string =>
  `${localized(event.title, locale) || strings.eventKinds[event.kind]} · ${formatDate(fromDbDate(event.date), locale)}`;

export interface LoadRequest {
  weddingId: string;
  timezone: string;
  locale: Locale;
  /** All events of the wedding when omitted. */
  eventId: string | null;
  /** Plan snapshot of the event, taken when the export was requested. */
  versionId: string | null;
  dietary: boolean;
}

@Injectable()
export class PrintDataLoader {
  constructor(@Inject(DB) private readonly db: Db) {}

  private events(weddingId: string, eventId: string | null): Promise<Event[]> {
    return this.db.event.findMany({
      where: { weddingId, ...(eventId ? { id: eventId } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    });
  }

  async load(request: LoadRequest): Promise<PrintData> {
    const events = await this.events(request.weddingId, request.eventId);
    const data: EventData[] = [];
    for (const event of events) data.push(await this.event(event, request));
    return { events: data, timeline: [], qr: null };
  }

  private async hall(event: Event, versionId: string | null): Promise<HallSnapshot | null> {
    if (versionId) {
      const version = await this.db.floorPlanVersion.findFirstOrThrow({
        where: { id: versionId, weddingId: event.weddingId },
      });
      const snapshot = version.snapshot as unknown as {
        widthCm: number;
        heightCm: number;
        /** Missing in snapshots saved before hall shapes. */
        parts?: unknown;
        elements: ElementDto[];
        assignments: SeatAssignmentDto[];
      };
      return {
        widthCm: snapshot.widthCm,
        heightCm: snapshot.heightCm,
        parts: readHallParts(snapshot.parts),
        elements: snapshot.elements.filter((e) => !e.deleted),
        seats: snapshot.assignments.flatMap((a) =>
          a.seat ? [{ guestId: a.guestId, ...a.seat }] : [],
        ),
      };
    }
    // Documents over every event read the plans as they are now.
    const plan = await this.db.floorPlan.findFirst({
      where: { weddingId: event.weddingId, eventId: event.id },
      include: {
        elements: { where: { deletedAt: null }, orderBy: [{ zIndex: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!plan) return null;
    const seats = await this.db.seatAssignment.findMany({
      where: { eventId: event.id, elementId: { not: null } },
    });
    return {
      widthCm: plan.widthCm,
      heightCm: plan.heightCm,
      parts: readHallParts(plan.parts),
      elements: plan.elements.map((e) => ({ ...e, shapeParams: e.shapeParams as object })),
      seats: seats.map((s) => ({
        guestId: s.guestId,
        elementId: s.elementId!,
        seatIndex: s.seatIndex!,
      })),
    };
  }

  private async event(event: Event, request: LoadRequest): Promise<EventData> {
    const { locale, dietary } = request;
    const strings = printStrings(locale);
    const [hall, guests, menu] = await Promise.all([
      this.hall(event, event.id === request.eventId ? request.versionId : null),
      this.db.guest.findMany({
        where: {
          weddingId: event.weddingId,
          deletedAt: null,
          household: { deletedAt: null, eventInvites: { some: { eventId: event.id } } },
        },
        orderBy: [{ householdId: 'asc' }, { position: 'asc' }, { id: 'asc' }],
        include: { responses: { where: { eventId: event.id } }, dietaryNote: dietary },
      }),
      this.db.menuOption.findMany({
        where: { eventId: event.id, deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return {
      id: event.id,
      subtitle: subtitle(event, locale, strings),
      date: fromDbDate(event.date),
      hall,
      menu: menu.map((m) => ({
        id: m.id,
        label: localized(m.label, locale),
        isChildMenu: m.isChildMenu,
      })),
      guests: guests.map((guest) => {
        const response = guest.responses[0];
        const note = dietary ? guest.dietaryNote : null;
        return {
          id: guest.id,
          firstName: guest.firstName,
          lastName: guest.lastName,
          ageGroup: guest.ageGroup,
          status: response?.status ?? 'pending',
          dishId: response?.menuOptionId ?? null,
          // Without consent, or after it was taken back, there is nothing to show.
          dietary: note?.consentAt && !note.withdrawnAt ? note.text : null,
        };
      }),
    };
  }

  async timeline(request: LoadRequest): Promise<TimelineDocumentEvent[]> {
    const events = await this.events(request.weddingId, request.eventId);
    const items = await this.db.timelineItem.findMany({
      where: { weddingId: request.weddingId, eventId: { in: events.map((e) => e.id) } },
    });
    const strings = printStrings(request.locale);
    return events.flatMap((event) => {
      const own = sortSchedule(items.filter((i) => i.eventId === event.id));
      if (own.length === 0) return [];
      const noon = resolveLocal(fromDbDate(event.date), '12:00', request.timezone);
      return [
        {
          subtitle: subtitle(event, request.locale, strings),
          zone: zoneLabel(noon, request.timezone),
          timezone: request.timezone,
          items: own,
        },
      ];
    });
  }
}

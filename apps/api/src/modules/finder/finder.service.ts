/**
 * "Find your table". Anyone with the wedding's QR code may ask, so the answer is narrow: a few
 * best matches with a first name, an initial and a table, and a hall that shows only tables.
 * Nothing here says how many guests there are or whether a name nearly matched.
 */
import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type {
  FinderEventDto,
  FinderFixtureDto,
  FinderInfoDto,
  FinderResultDto,
  FinderSettingsDto,
  FinderTableDto,
} from '@wp/core/contracts/finder';
import type { LocalizedText } from '@wp/core/contracts/events';
import type { ThemeOverrides } from '@wp/core/contracts/site';
import { AppError } from '@wp/core/errors';
import { findPeople, finderState, isEntranceCaption, tableLabelProblems } from '@wp/core/finder';
import { describeElement, isTableType, readHallParts, toPlan } from '@wp/core/floor';
import { tableLabelRoom } from '@wp/core/print';
import { fromDbDate } from '@wp/core/time';
import type { Db, Event, Wedding } from '@wp/db';
import type { AppConfig } from '../../config/env.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { weddingBrand } from '../studios/brand.js';

@Injectable()
export class FinderService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly plans: Plans,
  ) {}

  private async wedding(slug: string) {
    const wedding = await this.db.wedding.findUnique({
      where: { finderSlug: slug },
      include: { events: true, site: { select: { templateKey: true, tokens: true } } },
    });
    // Switched off looks exactly like never existing.
    if (!wedding?.finderEnabled) throw new AppError('not_found');
    return wedding;
  }

  private window(wedding: Wedding & { events: Event[] }, now: Date) {
    return finderState(
      wedding.events.map((event) => ({ event, date: fromDbDate(event.date) })),
      wedding.timezone,
      now,
      { daysBefore: wedding.finderDaysBefore, daysAfter: wedding.finderDaysAfter },
    );
  }

  async info(slug: string, now = new Date()): Promise<FinderInfoDto> {
    const wedding = await this.wedding(slug);
    const { state, opensOn } = this.window(wedding, now);
    return {
      state,
      opensOn,
      partner1Name: wedding.partner1Name,
      partner2Name: wedding.partner2Name,
      locales: wedding.locales,
      defaultLocale: wedding.defaultLocale,
      brand: await weddingBrand(
        { db: this.db, plans: this.plans, config: this.config },
        wedding.id,
      ),
      templateKey: wedding.site?.templateKey ?? 'olive',
      tokens: (wedding.site?.tokens ?? {}) as ThemeOverrides,
    };
  }

  async settings(wedding: Wedding): Promise<FinderSettingsDto> {
    const plans = await this.db.floorPlan.findMany({
      where: { weddingId: wedding.id },
      orderBy: [{ event: { sortOrder: 'asc' } }, { event: { date: 'asc' } }, { eventId: 'asc' }],
      select: {
        eventId: true,
        elements: { where: { deletedAt: null }, select: { type: true, tableLabel: true } },
      },
    });
    return {
      enabled: wedding.finderEnabled,
      slug: wedding.finderEnabled ? wedding.finderSlug : null,
      daysBefore: wedding.finderDaysBefore,
      daysAfter: wedding.finderDaysAfter,
      tableWarnings: plans
        .map(({ eventId, elements }) => ({ eventId, ...tableLabelProblems(elements) }))
        .filter((w) => w.duplicates.length > 0 || w.unlabelled > 0),
    };
  }

  async search(
    slug: string,
    query: string,
    now = new Date(),
    { exactOnly = false } = {},
  ): Promise<FinderResultDto> {
    const wedding = await this.wedding(slug);
    const open = this.window(wedding, now)
      .open.map(({ event }) => event)
      .sort(
        (a, b) =>
          a.date.getTime() - b.date.getTime() ||
          a.startTime.localeCompare(b.startTime) ||
          a.sortOrder - b.sortOrder,
      );
    const none: FinderResultDto = { matches: [], events: [] };
    if (open.length === 0) return none;

    const seats = await this.db.seatAssignment.findMany({
      where: {
        weddingId: wedding.id,
        eventId: { in: open.map((e) => e.id) },
        elementId: { not: null },
        guest: { deletedAt: null, household: { deletedAt: null } },
      },
      include: {
        guest: {
          include: {
            responses: { select: { eventId: true, status: true } },
            household: { select: { eventInvites: { select: { eventId: true } } } },
          },
        },
        element: true,
      },
    });
    const attending = seats.filter(
      ({ guest, element, eventId }) =>
        element &&
        !element.deletedAt &&
        guest.household.eventInvites.some((i) => i.eventId === eventId) &&
        !guest.responses.some((r) => r.eventId === eventId && r.status === 'declined'),
    );

    const people = new Map(attending.map(({ guest }) => [guest.id, guest]));
    const found = findPeople(query, [...people.values()], {
      limit: LIMITS.finderMaxResults,
      minLength: LIMITS.finderMinQueryLength,
      exactOnly,
    });
    if (found.length === 0) return none;

    const order = new Map(open.map((event, index) => [event.id, index]));
    const used = new Set<string>();
    const matches = found.map(({ person }) => ({
      firstName: person.firstName,
      lastInitial: [...person.lastName.trim()][0] ?? '',
      seats: attending
        .filter((s) => s.guest.id === person.id)
        .sort((a, b) => order.get(a.eventId)! - order.get(b.eventId)!)
        .map((s) => {
          used.add(s.eventId);
          return {
            eventId: s.eventId,
            tableId: s.elementId!,
            tableLabel: s.element!.tableLabel,
          };
        }),
    }));
    const events: FinderEventDto[] = [];
    for (const event of open.filter((e) => used.has(e.id))) events.push(await this.hall(event));
    return { matches, events };
  }

  /** The hall of one event reduced to its tables. */
  private async hall(event: Event): Promise<FinderEventDto> {
    const plan = await this.db.floorPlan.findUniqueOrThrow({
      where: { eventId: event.id },
      include: { elements: { where: { deletedAt: null }, orderBy: { id: 'asc' } } },
    });
    const tables: FinderTableDto[] = [];
    const fixtures: FinderFixtureDto[] = [];
    for (const row of plan.elements) {
      const element = { ...row, shapeParams: row.shapeParams as object };
      const { shapes } = describeElement(element);
      const outline = shapes.filter((shape) => shape.kind === 'circle' || shape.kind === 'path');
      const { id, type, x, y, rotation, w, h } = element;
      if (isTableType(type)) {
        const label = shapes.find((s) => s.kind === 'text' && s.role === 'table-label');
        tables.push({
          id,
          label: element.tableLabel,
          x,
          y,
          rotation,
          shapes: outline,
          labelAt: toPlan(element, label?.kind === 'text' ? label : { x: 0, y: 0 }),
          labelRoom: tableLabelRoom(element),
        });
      } else if (type === 'label') {
        if (isEntranceCaption(element.text)) {
          fixtures.push({ type: 'entrance', x, y, rotation, w, h, shapes: [] });
        }
      } else {
        fixtures.push({ type, x, y, rotation, w, h, shapes: outline });
      }
    }
    return {
      id: event.id,
      kind: event.kind,
      title: event.title as LocalizedText | null,
      date: fromDbDate(event.date),
      plan: {
        widthCm: plan.widthCm,
        heightCm: plan.heightCm,
        parts: readHallParts(plan.parts),
        tables,
        fixtures,
      },
    };
  }
}

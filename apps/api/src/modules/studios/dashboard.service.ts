/** The studio's list of weddings: a fixed number of grouped queries whatever its length. */
import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@wp/config/locales';
import type {
  ArchiveWeddingsDto,
  archiveWeddingsSchema,
  AttentionReason,
  dashboardQuerySchema,
  exportQuerySchema,
  StudioDashboardDto,
  StudioWeddingRow,
} from '@wp/core/contracts/studio';
import { fromDbDate, isArchived, toDbDate, todayIn } from '@wp/core/time';
import { Prisma, type Db, type User } from '@wp/db';
import { AppError } from '@wp/core/errors';
import type { z } from 'zod';
import type { StudioContext } from '../../access/types.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import { mailStrings } from '../../mail/messages.js';
import { csv } from './csv.js';

type Filters = Omit<z.output<typeof dashboardQuerySchema>, 'page' | 'pageSize'>;
type Row = StudioWeddingRow & { createdAt: number };

const DEADLINE_NEAR_DAYS = 14;
const UNANSWERED_SHARE = 0.4;
const UNANSWERED_WINDOW_DAYS = 45;
const ATTENTION_LIMIT = 20;
const DAY_MS = 86_400_000;

const daysBetween = (from: string, to: string) =>
  Math.round((toDbDate(to).getTime() - toDbDate(from).getTime()) / DAY_MS);

interface HouseholdCounts {
  weddingId: string;
  households: number;
  responded: number;
  notSent: number;
}

interface Count {
  weddingId: string;
  count: number;
}

function attentionOf(
  row: Pick<Row, 'status' | 'daysLeft' | 'households' | 'respondedHouseholds' | 'rsvpDeadline'>,
  today: string,
): AttentionReason[] {
  const unanswered = row.households - row.respondedHouseholds;
  if (row.status === 'archived' || row.daysLeft < 0 || unanswered === 0) return [];
  const toDeadline = row.rsvpDeadline === null ? null : daysBetween(today, row.rsvpDeadline);
  const reasons: AttentionReason[] = [];
  if (toDeadline !== null && toDeadline >= 0 && toDeadline <= DEADLINE_NEAR_DAYS) {
    reasons.push('deadline_near');
  }
  const late = (toDeadline !== null && toDeadline < 0) || row.daysLeft <= UNANSWERED_WINDOW_DAYS;
  if (late && unanswered / row.households >= UNANSWERED_SHARE) reasons.push('many_unanswered');
  return reasons;
}

/** Upcoming weddings soonest first, then past ones most recent first. */
const byDate = (a: Row, b: Row) => {
  const past = Number(a.daysLeft < 0) - Number(b.daysLeft < 0);
  return past !== 0 ? past : Math.abs(a.daysLeft) - Math.abs(b.daysLeft);
};

const COMPARE: Record<Filters['sort'], (a: Row, b: Row) => number> = {
  date: byDate,
  name: (a, b) =>
    `${a.partner1Name} ${a.partner2Name}`.localeCompare(
      `${b.partner1Name} ${b.partner2Name}`,
      'uk',
    ),
  answered: (a, b) => (a.answeredPercent ?? -1) - (b.answeredPercent ?? -1),
  unseated: (a, b) => a.unseated - b.unseated,
  not_sent: (a, b) => a.notSent - b.notSent,
  created: (a, b) => a.createdAt - b.createdAt,
};

function select(rows: Row[], filters: Filters): Row[] {
  const needle = filters.q?.toLocaleLowerCase('uk');
  const matches = (row: Row) =>
    (filters.status === 'all' ||
      (filters.status === 'current' ? row.status !== 'archived' : row.status === filters.status)) &&
    (!filters.attention || row.attention.length > 0) &&
    (!needle ||
      `${row.partner1Name} ${row.partner2Name} ${row.city}`
        .toLocaleLowerCase('uk')
        .includes(needle));
  const sign = filters.dir === 'desc' ? -1 : 1;
  const compare = COMPARE[filters.sort];
  return rows.filter(matches).sort((a, b) => sign * compare(a, b) || a.id.localeCompare(b.id));
}

const toRow = ({ createdAt: _, ...row }: Row): StudioWeddingRow => row;

@Injectable()
export class DashboardService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
    private readonly plans: Plans,
  ) {}

  async dashboard(
    studio: StudioContext,
    { page, pageSize, ...filters }: z.output<typeof dashboardQuerySchema>,
  ): Promise<StudioDashboardDto> {
    const rows = await this.rows(studio);
    const selected = select(rows, filters);
    const counts = { all: rows.length, active: 0, archived: 0, read_only: 0 };
    for (const row of rows) counts[row.status] += 1;
    return {
      items: selected.slice((page - 1) * pageSize, page * pageSize).map(toRow),
      total: selected.length,
      page,
      pageSize,
      counts,
      attention: rows
        .filter((r) => r.attention.length > 0)
        .sort((a, b) => b.attention.length - a.attention.length || byDate(a, b))
        .slice(0, ATTENTION_LIMIT)
        .map(toRow),
    };
  }

  async export(
    studio: StudioContext,
    user: User,
    { ids, ...filters }: z.output<typeof exportQuerySchema>,
    locale: Locale,
  ): Promise<string> {
    const wanted = ids && new Set(ids);
    const rows = await this.rows(studio);
    // Ticked rows are exported whatever the list is filtered to.
    const selected = wanted
      ? select(
          rows.filter((r) => wanted.has(r.id)),
          { ...filters, status: 'all', q: undefined, attention: false },
        )
      : select(rows, filters);
    const t = mailStrings(locale).weddingExport;
    await this.activity.record({
      studioId: studio.studioId,
      actor: { type: 'user', userId: user.id, label: user.name },
      action: 'studio.weddings_exported',
      entityType: 'studio',
      entityId: studio.studioId,
      meta: { weddings: selected.length },
    });
    return csv([
      [t.couple, t.date, t.city, t.status, t.households, t.answered, t.unseated, t.notSent],
      ...selected.map((row) => [
        `${row.partner1Name} & ${row.partner2Name}`,
        row.date,
        row.city,
        t[row.status],
        row.households,
        row.answeredPercent ?? '',
        row.unseated,
        row.notSent,
      ]),
    ]);
  }

  async setArchived(
    studio: StudioContext,
    user: User,
    { ids, archived }: z.output<typeof archiveWeddingsSchema>,
  ): Promise<ArchiveWeddingsDto> {
    const { studioId } = studio;
    const wanted = [...new Set(ids)];
    return this.db.$transaction(async (tx) => {
      const links = await tx.weddingStudioLink.findMany({
        where: { studioId, unlinkedAt: null, weddingId: { in: wanted } },
        select: {
          id: true,
          weddingId: true,
          archivedAt: true,
          wedding: { select: { date: true, timezone: true } },
        },
      });
      // All or nothing: one foreign id means the caller does not know what it is filing.
      if (new Set(links.map((l) => l.weddingId)).size !== wanted.length) {
        throw new AppError('not_found');
      }
      const now = new Date();
      // A wedding its date has archived cannot be brought back, whatever was done by hand.
      const changing = links
        .filter(({ archivedAt, wedding }) => {
          if (archived) return archivedAt === null;
          return (
            archivedAt !== null && !isArchived(fromDbDate(wedding.date), wedding.timezone, now)
          );
        })
        .map((l) => l.id);
      if (changing.length === 0) return { changed: 0 };
      // Asked for again in the update itself: a parallel call may have got there first.
      const { count } = await tx.weddingStudioLink.updateMany({
        where: { id: { in: changing }, archivedAt: archived ? null : { not: null } },
        data: { archivedAt: archived ? new Date() : null },
      });
      if (count === 0) return { changed: 0 };
      await this.activity.record(
        {
          studioId,
          actor: { type: 'user', userId: user.id, label: user.name },
          action: archived ? 'studio.weddings_archived' : 'studio.weddings_restored',
          entityType: 'studio',
          entityId: studioId,
          meta: { weddings: count },
        },
        tx,
      );
      return { changed: count };
    });
  }

  private async rows(studio: StudioContext): Promise<Row[]> {
    const { studioId, subscriptionActive, overLimit } = studio;
    const now = new Date();
    const weddings = await this.db.wedding.findMany({
      where: { studioLinks: { some: { studioId, unlinkedAt: null } } },
      select: {
        id: true,
        publicId: true,
        partner1Name: true,
        partner2Name: true,
        date: true,
        city: true,
        timezone: true,
        rsvpDeadline: true,
        createdAt: true,
        studioLinks: { where: { studioId, unlinkedAt: null }, select: { archivedAt: true } },
        members: { where: { role: 'couple' }, select: { id: true } },
        teamInvites: {
          where: { kind: 'couple', acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
          select: { id: true },
        },
      },
    });
    if (weddings.length === 0) return [];
    const overPlan = subscriptionActive
      ? await this.plans.studioOverLimit(studioId)
      : new Set<string>();
    const ids = Prisma.join(weddings.map((w) => w.id));
    const [households, guests, unseated] = await Promise.all([
      this.db.$queryRaw<HouseholdCounts[]>`
        SELECT "weddingId", count(*)::int AS "households", count("respondedAt")::int AS "responded",
               (count(*) FILTER (WHERE "sentAt" IS NULL))::int AS "notSent"
        FROM "Household" WHERE "weddingId" IN (${ids}) AND "deletedAt" IS NULL
        GROUP BY "weddingId"`,
      this.db.$queryRaw<Count[]>`
        SELECT g."weddingId", count(*)::int AS "count"
        FROM "Guest" g JOIN "Household" h ON h."id" = g."householdId"
        WHERE g."weddingId" IN (${ids}) AND g."deletedAt" IS NULL AND h."deletedAt" IS NULL
        GROUP BY g."weddingId"`,
      // The same definition as the couple's overview: banquets and events with a plan are seated.
      this.db.$queryRaw<Count[]>`
        SELECT r."weddingId", count(*)::int AS "count"
        FROM "EventResponse" r
        JOIN "Event" e ON e."id" = r."eventId"
        JOIN "Guest" g ON g."id" = r."guestId" AND g."deletedAt" IS NULL
        JOIN "Household" h ON h."id" = g."householdId" AND h."deletedAt" IS NULL
        JOIN "HouseholdEventInvite" i ON i."householdId" = h."id" AND i."eventId" = r."eventId"
        WHERE r."weddingId" IN (${ids}) AND r."status" = 'attending'
          AND (e."kind" = 'banquet'
               OR EXISTS (SELECT 1 FROM "FloorPlan" p WHERE p."eventId" = e."id"))
          AND NOT EXISTS (
            SELECT 1 FROM "SeatAssignment" a
            WHERE a."eventId" = r."eventId" AND a."guestId" = r."guestId"
              AND a."elementId" IS NOT NULL)
        GROUP BY r."weddingId"`,
    ]);
    const byId = <T extends { weddingId: string }>(list: T[]) =>
      new Map(list.map((item) => [item.weddingId, item]));
    const [householdsOf, guestsOf, unseatedOf] = [byId(households), byId(guests), byId(unseated)];

    return weddings.map((wedding) => {
      const date = fromDbDate(wedding.date);
      const today = todayIn(wedding.timezone, now);
      const counted = householdsOf.get(wedding.id);
      const total = counted?.households ?? 0;
      const responded = counted?.responded ?? 0;
      const past = isArchived(date, wedding.timezone, now);
      const putAway = wedding.studioLinks.some((link) => link.archivedAt !== null);
      const row = {
        id: wedding.id,
        publicId: wedding.publicId,
        partner1Name: wedding.partner1Name,
        partner2Name: wedding.partner2Name,
        date,
        city: wedding.city,
        daysLeft: daysBetween(today, date),
        archivedByStudio: putAway && !past,
        status:
          past || putAway
            ? ('archived' as const)
            : subscriptionActive && !overLimit && !overPlan.has(wedding.id)
              ? ('active' as const)
              : ('read_only' as const),
        overPlanLimit: overPlan.has(wedding.id),
        hasCouple: wedding.members.length > 0,
        coupleInvitePending: wedding.teamInvites.length > 0,
        rsvpDeadline: wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline),
        households: total,
        respondedHouseholds: responded,
        answeredPercent: total === 0 ? null : Math.round((responded / total) * 100),
        guests: guestsOf.get(wedding.id)?.count ?? 0,
        unseated: unseatedOf.get(wedding.id)?.count ?? 0,
        notSent: counted?.notSent ?? 0,
        createdAt: wedding.createdAt.getTime(),
      };
      return { ...row, attention: attentionOf(row, today) };
    });
  }
}

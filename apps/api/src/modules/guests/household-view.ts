import { countByEvent } from '@wp/core/guests/counters';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import type { DbClient, Prisma } from '@wp/db';

const include = (guestWhere: Prisma.GuestWhereInput) =>
  ({
    eventInvites: { select: { eventId: true } },
    inviteTokens: { select: { revokedAt: true } },
    messages: { orderBy: { updatedAt: 'desc' } },
    guests: {
      where: guestWhere,
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
      include: {
        responses: true,
        assignments: {
          where: { elementId: { not: null } },
          include: { element: { select: { tableLabel: true } } },
        },
        dietaryNote: { select: { text: true } },
      },
    },
  }) satisfies Prisma.HouseholdInclude;

type Row = Prisma.HouseholdGetPayload<{ include: ReturnType<typeof include> }>;

export interface ViewOptions {
  /** Whether the caller may know that a guest has a dietary note. */
  dietary: boolean;
}

export const linkStatus = (tokens: { revokedAt: Date | null }[]) =>
  tokens.some((t) => !t.revokedAt) ? 'active' : tokens.length > 0 ? 'revoked' : 'none';

const iso = (value: Date | null) => value?.toISOString() ?? null;

function toDto(row: Row, options: ViewOptions): HouseholdDto {
  const eventIds = row.eventInvites.map((i) => i.eventId);
  return {
    id: row.id,
    name: row.name,
    preferredLocale: row.preferredLocale,
    phoneE164: row.phoneE164,
    email: row.email,
    note: row.note,
    plusOnesAllowed: row.plusOnesAllowed,
    version: row.version,
    eventIds,
    linkStatus: linkStatus(row.inviteTokens),
    sentAt: iso(row.sentAt),
    firstOpenedAt: iso(row.firstOpenedAt),
    respondedAt: iso(row.respondedAt),
    deletedAt: iso(row.deletedAt),
    message: row.messages[0]?.text ?? null,
    guests: row.guests.map((guest) => ({
      id: guest.id,
      householdId: guest.householdId,
      firstName: guest.firstName,
      lastName: guest.lastName,
      ageGroup: guest.ageGroup,
      side: guest.side,
      groupName: guest.groupName,
      tags: guest.tags,
      isPlusOne: guest.isPlusOne,
      needsTransfer: guest.needsTransfer,
      needsLodging: guest.needsLodging,
      logisticsNote: guest.logisticsNote,
      deletedAt: iso(guest.deletedAt),
      responses: guest.responses
        .filter((r) => eventIds.includes(r.eventId))
        .map((r) => ({
          eventId: r.eventId,
          status: r.status,
          menuOptionId: r.menuOptionId,
          source: r.source,
          respondedAt: iso(r.respondedAt),
        })),
      seats: guest.assignments.map((a) => ({
        eventId: a.eventId,
        tableLabel: a.element?.tableLabel ?? null,
      })),
      hasDietary: options.dietary ? Boolean(guest.dietaryNote?.text) : null,
    })),
  };
}

/** A fixed number of queries whatever the size of the list: relations load in batches. */
export async function loadHouseholds(
  db: DbClient,
  where: Prisma.HouseholdWhereInput,
  options: ViewOptions,
  guestWhere: Prisma.GuestWhereInput = { deletedAt: null },
): Promise<HouseholdDto[]> {
  const rows = await db.household.findMany({
    where,
    include: include(guestWhere),
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => toDto(row, options));
}

export async function guestStatistics(db: DbClient, weddingId: string, households: HouseholdDto[]) {
  const events = await db.event.findMany({
    where: { weddingId },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: { menuOptions: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } } },
  });
  return {
    events,
    totals: {
      households: households.length,
      guests: households.reduce((sum, h) => sum + h.guests.length, 0),
      notSentHouseholds: households.filter((h) => !h.sentAt).length,
      openedHouseholds: households.filter((h) => h.firstOpenedAt).length,
      respondedHouseholds: households.filter((h) => h.respondedAt).length,
    },
    counters: countByEvent(
      events.map((e) => ({ id: e.id, menuOptionIds: e.menuOptions.map((o) => o.id) })),
      households,
    ),
  };
}

/** Seat rows. Everything that writes them holds the plan lock (PlanStore.write). */
import type { SeatingGuestDto } from '@wp/core/contracts/floor';
import type { SeatAssignmentDto } from '@wp/core/contracts/seating';
import { remapSeats, type ElementShape } from '@wp/core/floor';
import type { SeatRef } from '@wp/core/seating';
import type { DbClient, FloorElement, Prisma, SeatAssignment } from '@wp/db';
import { toAssignmentDto } from '../floor/mapping.js';
import type { PlanTx } from '../floor/plan-store.js';

export interface SeatState {
  guestId: string;
  seat: SeatRef | null;
  displacedFrom: SeatAssignmentDto['displacedFrom'];
}

/** Seated or on the "lost their seat" list; other rows are tombstones for the change feed. */
export const HELD: Prisma.SeatAssignmentWhereInput = {
  OR: [{ elementId: { not: null } }, { displacedFromElementId: { not: null } }],
};

export async function writeSeats(
  ctx: PlanTx,
  states: readonly SeatState[],
): Promise<SeatAssignmentDto[]> {
  if (states.length === 0) return [];
  const { weddingId, eventId } = ctx.plan;
  const revision = ctx.revision();
  const rows = states.map(({ guestId, seat, displacedFrom }) => ({
    weddingId,
    eventId,
    guestId,
    revision,
    elementId: seat?.elementId ?? null,
    seatIndex: seat?.seatIndex ?? null,
    displacedFromElementId: seat ? null : (displacedFrom?.elementId ?? null),
    displacedFromSeatIndex: seat ? null : (displacedFrom?.seatIndex ?? null),
    displacedFromLabel: seat ? null : (displacedFrom?.label ?? null),
  }));
  // Removing all moved guests first lets seats be exchanged without unique violations.
  await ctx.tx.seatAssignment.deleteMany({
    where: { eventId, guestId: { in: states.map((s) => s.guestId) } },
  });
  await ctx.tx.seatAssignment.createMany({ data: rows });
  return rows.map((row) => toAssignmentDto(row as SeatAssignment));
}

const unseated = (guestId: string): SeatState => ({ guestId, seat: null, displacedFrom: null });

/** Frees the seats of guests who were deleted or are no longer invited to the event. */
export async function releaseUninvited(ctx: PlanTx): Promise<number> {
  const stale = await staleGuestIds(ctx.tx, ctx.plan.eventId);
  await writeSeats(ctx, stale.map(unseated));
  return stale.length;
}

export async function staleGuestIds(client: DbClient, eventId: string): Promise<string[]> {
  const rows = await client.$queryRaw<{ guestId: string }[]>`
    SELECT a."guestId" FROM "SeatAssignment" a
    JOIN "Guest" g ON g."id" = a."guestId"
    JOIN "Household" h ON h."id" = g."householdId"
    WHERE a."eventId" = ${eventId}
      AND (a."elementId" IS NOT NULL OR a."displacedFromElementId" IS NOT NULL)
      AND (g."deletedAt" IS NOT NULL OR h."deletedAt" IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM "HouseholdEventInvite" i
        WHERE i."householdId" = g."householdId" AND i."eventId" = a."eventId"))`;
  return rows.map((row) => row.guestId);
}

/**
 * After a table changed: guests keep their side of it, and those it has no seat for go to the
 * "lost their seat" list.
 */
export async function relayoutSeats(
  ctx: PlanTx,
  before: ElementShape,
  after: ElementShape & { id: string; tableLabel: string | null },
): Promise<SeatAssignmentDto[]> {
  const rows = await ctx.tx.seatAssignment.findMany({ where: { elementId: after.id } });
  const moves = remapSeats(
    before,
    after,
    rows.map((row) => row.seatIndex!),
  );
  return writeSeats(
    ctx,
    rows.flatMap(({ guestId, seatIndex }): SeatState[] => {
      const from = seatIndex!;
      const to = moves.get(from);
      if (to === from) return [];
      if (to !== undefined) {
        return [{ guestId, seat: { elementId: after.id, seatIndex: to }, displacedFrom: null }];
      }
      const displacedFrom = { elementId: after.id, seatIndex: from, label: after.tableLabel };
      return [{ guestId, seat: null, displacedFrom }];
    }),
  );
}

/** Moves everybody seated at a removed element to the "lost their seat" list. */
export async function displaceSeats(
  ctx: PlanTx,
  element: Pick<FloorElement, 'id' | 'tableLabel'>,
): Promise<SeatAssignmentDto[]> {
  const rows = await ctx.tx.seatAssignment.findMany({ where: { elementId: element.id } });
  return writeSeats(
    ctx,
    rows.map((row) => ({
      guestId: row.guestId,
      seat: null,
      displacedFrom: {
        elementId: element.id,
        seatIndex: row.seatIndex!,
        label: element.tableLabel,
      },
    })),
  );
}

/** Returns displaced guests to the seats they had on this element, where those are free. */
export async function reseatDisplaced(
  ctx: PlanTx,
  element: Pick<FloorElement, 'id' | 'seatCount'>,
): Promise<SeatAssignmentDto[]> {
  const { eventId } = ctx.plan;
  const [lost, taken] = await Promise.all([
    ctx.tx.seatAssignment.findMany({
      where: {
        eventId,
        displacedFromElementId: element.id,
        displacedFromSeatIndex: { lt: element.seatCount },
      },
      orderBy: [{ revision: 'desc' }, { guestId: 'asc' }],
    }),
    ctx.tx.seatAssignment.findMany({
      where: { eventId, elementId: element.id },
      select: { seatIndex: true },
    }),
  ]);
  const used = new Set(taken.map((row) => row.seatIndex!));
  const back: SeatState[] = [];
  for (const row of lost) {
    const seatIndex = row.displacedFromSeatIndex!;
    if (used.has(seatIndex)) continue;
    used.add(seatIndex);
    back.push({
      guestId: row.guestId,
      seat: { elementId: element.id, seatIndex },
      displacedFrom: null,
    });
  }
  return writeSeats(ctx, back);
}

/** Guests invited to the event, with their answer for it. */
export async function invitedGuests(
  client: DbClient,
  weddingId: string,
  eventId: string,
  where: Prisma.GuestWhereInput = {},
): Promise<(SeatingGuestDto & { householdName: string })[]> {
  const rows = await client.guest.findMany({
    where: {
      AND: [
        where,
        {
          weddingId,
          deletedAt: null,
          household: { deletedAt: null, eventInvites: { some: { eventId } } },
        },
      ],
    },
    select: {
      id: true,
      householdId: true,
      firstName: true,
      lastName: true,
      ageGroup: true,
      side: true,
      groupName: true,
      isPlusOne: true,
      household: { select: { name: true } },
      responses: { where: { eventId }, select: { status: true } },
    },
    orderBy: [{ householdId: 'asc' }, { position: 'asc' }, { id: 'asc' }],
  });
  return rows.map(({ household, responses, ...guest }) => ({
    ...guest,
    householdName: household.name,
    rsvp: responses[0]?.status ?? 'pending',
  }));
}

export async function declinedSeated(client: DbClient, eventId: string): Promise<string[]> {
  const rows = await client.seatAssignment.findMany({
    where: {
      eventId,
      AND: HELD,
      guest: { deletedAt: null, responses: { some: { eventId, status: 'declined' } } },
    },
    select: { guestId: true },
    orderBy: { guestId: 'asc' },
  });
  return rows.map((row) => row.guestId);
}

import type { Prisma } from '@wp/db';

type Tx = Prisma.TransactionClient;

export const countSeated = (tx: Tx, guestIds: string[], eventIds?: string[]) =>
  tx.seatAssignment.count({
    where: {
      guestId: { in: guestIds },
      elementId: { not: null },
      ...(eventIds ? { eventId: { in: eventIds } } : {}),
    },
  });

/**
 * Turns the guests' seats into tombstones and moves each plan revision, so other editors see
 * the seats become free. The caller holds lockPlans.
 */
export async function freeSeats(tx: Tx, guestIds: string[], eventIds?: string[]): Promise<void> {
  const where: Prisma.SeatAssignmentWhereInput = {
    guestId: { in: guestIds },
    ...(eventIds ? { eventId: { in: eventIds } } : {}),
    OR: [{ elementId: { not: null } }, { displacedFromElementId: { not: null } }],
  };
  const affected = await tx.seatAssignment.findMany({
    where,
    select: { eventId: true },
    distinct: ['eventId'],
  });
  for (const { eventId } of affected) {
    const plan = await tx.floorPlan.update({
      where: { eventId },
      data: { revision: { increment: 1 } },
    });
    await tx.seatAssignment.updateMany({
      where: { ...where, eventId },
      data: {
        elementId: null,
        seatIndex: null,
        displacedFromElementId: null,
        displacedFromSeatIndex: null,
        displacedFromLabel: null,
        revision: plan.revision,
      },
    });
  }
}

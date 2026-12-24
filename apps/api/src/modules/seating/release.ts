/** For the guest module: deleting a guest who has a seat needs a confirmation, then frees it. */
import type { DbClient, Prisma } from '@wp/db';
import { HELD, writeSeats } from './assignments.js';

/** Which of the guests sit (or lost a seat) somewhere, per event. */
export async function seatedGuests(
  client: DbClient,
  weddingId: string,
  guestIds: readonly string[],
): Promise<{ guestId: string; eventId: string }[]> {
  return client.seatAssignment.findMany({
    where: { weddingId, guestId: { in: [...guestIds] }, AND: HELD },
    select: { guestId: true, eventId: true },
  });
}

/**
 * Frees the guests' seats in every event inside the caller's transaction, taking the plan locks
 * in a fixed order, so editors learn about it from the change feed.
 */
export async function releaseGuestSeats(
  tx: Prisma.TransactionClient,
  weddingId: string,
  guestIds: readonly string[],
): Promise<void> {
  const seated = await seatedGuests(tx, weddingId, guestIds);
  const eventIds = [...new Set(seated.map((s) => s.eventId))].sort();
  for (const eventId of eventIds) {
    await tx.$queryRaw`SELECT 1 FROM "FloorPlan" WHERE "eventId" = ${eventId} FOR UPDATE`;
    const plan = await tx.floorPlan.findUnique({ where: { eventId } });
    if (!plan) continue;
    const revision = plan.revision + 1;
    await writeSeats(
      { tx, plan, previous: plan.revision, revision: () => revision, current: () => revision },
      seated
        .filter((s) => s.eventId === eventId)
        .map((s) => ({ guestId: s.guestId, seat: null, displacedFrom: null })),
    );
    await tx.floorPlan.update({ where: { id: plan.id }, data: { revision } });
  }
}

import { Prisma } from '@wp/db';

type Tx = Prisma.TransactionClient;

// Lock order everywhere: wedding, households (by id), floor plans (by id). NO KEY UPDATE keeps
// inserts that only reference the row (a guest answering) from deadlocking with these.

export async function lockWedding(tx: Tx, weddingId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "Wedding" WHERE "id" = ${weddingId} FOR NO KEY UPDATE`;
}

export async function lockHouseholds(tx: Tx, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT 1 FROM "Household" WHERE "id" IN (${Prisma.join([...ids])})
    ORDER BY "id" FOR NO KEY UPDATE`;
}

/** Floor and seating changes are serialized on the plan row (D21). */
export async function lockPlans(tx: Tx, weddingId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 FROM "FloorPlan" WHERE "weddingId" = ${weddingId} ORDER BY "id" FOR UPDATE`;
}

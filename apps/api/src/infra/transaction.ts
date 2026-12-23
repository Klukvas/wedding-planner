import { setTimeout as sleep } from 'node:timers/promises';
import { Prisma, type Db } from '@wp/db';

export type Tx = Prisma.TransactionClient;

// One lock order for every transaction, so writers cannot wait for each other in a circle:
// Wedding, then households (by id), then floor plans (by id), then events. NO KEY UPDATE keeps
// inserts that only reference a row (a guest answering) from colliding with these locks.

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

/** Only for removing the event: it must wait for every answer being written to it. */
export async function lockEvent(tx: Tx, eventId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "Event" WHERE "id" = ${eventId} FOR UPDATE`;
}

/** Prisma's write conflict, and the database's serialization failure and deadlock. */
const RETRYABLE = new Set(['P2034', '40001', '40P01']);
const ATTEMPTS = 4;

type Loose = { code?: unknown; originalCode?: unknown; cause?: unknown; meta?: unknown };

/** A raw query reports the database code deep inside the adapter error. */
export function isWriteConflict(error: unknown, depth = 0): boolean {
  if (typeof error !== 'object' || error === null || depth > 5) return false;
  const { code, originalCode, cause, meta } = error as Loose;
  if (RETRYABLE.has(code as string) || RETRYABLE.has(originalCode as string)) return true;
  const adapter = (meta as { driverAdapterError?: unknown } | undefined)?.driverAdapterError;
  return isWriteConflict(cause, depth + 1) || isWriteConflict(adapter, depth + 1);
}

/**
 * An interactive transaction that runs again when the database gave up on it. `work` may run
 * several times, so it must not have effects outside the transaction.
 */
export async function transact<T>(
  db: Db,
  work: (tx: Tx) => Promise<T>,
  options?: { timeout?: number; maxWait?: number },
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.$transaction(work, options);
    } catch (error) {
      if (attempt >= ATTEMPTS || !isWriteConflict(error)) throw error;
      await sleep(Math.random() * 40 * attempt);
    }
  }
}

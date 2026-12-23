import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import { TABLE_TYPES } from '@wp/core/floor';
import type { Db, DbClient, FloorPlan, Prisma } from '@wp/db';
import { DB } from '../../infra/tokens.js';
import { releaseUninvited } from '../seating/assignments.js';

export interface PlanTx {
  tx: Prisma.TransactionClient;
  /** The locked row as it was before this transaction. */
  plan: FloorPlan;
  /** Revision of this transaction; asking for it marks the plan as changed. */
  revision(): number;
  /** Revision the plan has once the transaction commits. */
  current(): number;
}

/** Writers queue on the plan row, so waiting for a turn must not fail quickly. */
const WRITE_OPTIONS = { maxWait: 15_000, timeout: 15_000 };

@Injectable()
export class PlanStore {
  constructor(@Inject(DB) private readonly db: Db) {}

  async assertEvent(weddingId: string, eventId: string): Promise<void> {
    const event = await this.db.event.findFirst({
      where: { id: eventId, weddingId },
      select: { id: true },
    });
    if (!event) throw new AppError('not_found');
  }

  async find(weddingId: string, eventId: string, client: DbClient = this.db): Promise<FloorPlan> {
    const plan = await client.floorPlan.findFirst({ where: { weddingId, eventId } });
    if (!plan) throw new AppError('not_found');
    return plan;
  }

  /**
   * Every change of a plan, its elements, seats and rules runs here: the row lock serializes
   * them, which keeps revisions gapless and closes races such as shrinking a table while a
   * guest is being seated at it.
   */
  write<T>(weddingId: string, eventId: string, run: (ctx: PlanTx) => Promise<T>): Promise<T> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT 1 FROM "FloorPlan"
        WHERE "weddingId" = ${weddingId} AND "eventId" = ${eventId} FOR UPDATE`;
      const plan = await this.find(weddingId, eventId, tx);
      let changed = false;
      const ctx: PlanTx = {
        tx,
        plan,
        revision: () => {
          changed = true;
          return plan.revision + 1;
        },
        current: () => plan.revision + (changed ? 1 : 0),
      };
      await releaseUninvited(ctx);
      const result = await run(ctx);
      if (changed) {
        await tx.floorPlan.update({
          where: { id: plan.id },
          data: { revision: plan.revision + 1 },
        });
      }
      return result;
    }, WRITE_OPTIONS);
  }

  /** A consistent view of several tables without blocking writers. */
  read<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.db.$transaction(run, { isolationLevel: 'RepeatableRead', ...WRITE_OPTIONS });
  }

  /**
   * Table quota is per wedding, over all its plans. The wedding row lock serializes table
   * creation in different plans; take it after the plan lock.
   */
  async assertTableRoom(
    ctx: PlanTx,
    weddingId: string,
    limit: number | null,
    add: number,
    excludePlanId?: string,
  ): Promise<void> {
    if (limit === null || add <= 0) return;
    await ctx.tx.$queryRaw`SELECT 1 FROM "Wedding" WHERE "id" = ${weddingId} FOR NO KEY UPDATE`;
    const used = await ctx.tx.floorElement.count({
      where: {
        weddingId,
        deletedAt: null,
        type: { in: [...TABLE_TYPES] },
        ...(excludePlanId ? { planId: { not: excludePlanId } } : {}),
      },
    });
    if (used + add > limit) {
      throw new AppError('plan_limit_reached', 'Plan limit reached', { limit, name: 'tables' });
    }
  }

  /**
   * Tables beyond the plan limit (after a downgrade) in creation order: they may be emptied or
   * deleted, not edited or filled.
   */
  async readOnlyTables(
    weddingId: string,
    limit: number | null,
    client: DbClient = this.db,
  ): Promise<{ total: number; ids: Set<string> }> {
    const tables = await client.floorElement.findMany({
      where: { weddingId, deletedAt: null, type: { in: [...TABLE_TYPES] } },
      select: { id: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const over = limit === null ? [] : tables.slice(limit);
    return { total: tables.length, ids: new Set(over.map((t) => t.id)) };
  }

  async assertWritable(
    ctx: PlanTx,
    weddingId: string,
    limit: number | null,
    elementIds: readonly string[],
  ): Promise<void> {
    if (limit === null) return;
    const { ids } = await this.readOnlyTables(weddingId, limit, ctx.tx);
    if (elementIds.some((id) => ids.has(id))) {
      throw new AppError('plan_limit_reached', 'This table is over the plan limit', {
        limit,
        name: 'tables',
      });
    }
  }
}

import { Inject, Injectable } from '@nestjs/common';
import type {
  ElementDto,
  RestoreResultDto,
  VersionDto,
  VersionPreviewDto,
} from '@wp/core/contracts/floor';
import type { RuleDto, SeatAssignmentDto } from '@wp/core/contracts/seating';
import { AppError } from '@wp/core/errors';
import { isTableType, readHallParts } from '@wp/core/floor';
import type { Db, FloorPlanVersion, PlanVersionReason, Prisma, User } from '@wp/db';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import { HELD, invitedGuests, writeSeats, type SeatState } from '../seating/assignments.js';
import type { FloorRef } from './floor.service.js';
import { toAssignmentDto, toElementDto, toRuleDto } from './mapping.js';
import { PlanStore, type PlanTx } from './plan-store.js';

const MAX_SAVED_VERSIONS = 50;
/** Automatic snapshots beyond this are dropped, oldest first. */
const MAX_AUTOMATIC_VERSIONS = 30;

interface Snapshot {
  widthCm: number;
  heightCm: number;
  gridCm: number;
  /** Missing in snapshots saved before hall shapes; always read through `readHallParts`. */
  parts?: unknown;
  elements: ElementDto[];
  assignments: SeatAssignmentDto[];
  rules: RuleDto[];
  /** Tables of the whole wedding at that moment; restoring may reach this count again. */
  weddingTables?: number;
}

const snapshotOf = (version: FloorPlanVersion) => version.snapshot as unknown as Snapshot;

const toVersionDto = (version: Omit<FloorPlanVersion, 'snapshot'>): VersionDto => ({
  id: version.id,
  name: version.name,
  reason: version.reason,
  revision: version.revision,
  createdAt: version.createdAt.toISOString(),
});

@Injectable()
export class VersionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly store: PlanStore,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
  ) {}

  async list(ref: FloorRef): Promise<VersionDto[]> {
    const plan = await this.store.find(ref.weddingId, ref.eventId);
    const versions = await this.db.floorPlanVersion.findMany({
      where: { planId: plan.id },
      omit: { snapshot: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return versions.map(toVersionDto);
  }

  save(ref: FloorRef, user: User, name: string | undefined): Promise<VersionDto> {
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      const saved = await ctx.tx.floorPlanVersion.count({
        where: { planId: ctx.plan.id, reason: 'manual' },
      });
      this.plans.assertWithinLimit(MAX_SAVED_VERSIONS, saved, 'versions');
      return toVersionDto(await this.snapshot(ctx, 'manual', user.id, name));
    });
  }

  /** Call when a plan is exported; an unchanged plan reuses its last export snapshot. */
  snapshotForExport(weddingId: string, eventId: string, userId?: string): Promise<VersionDto> {
    return this.store.write(weddingId, eventId, async (ctx) => {
      const last = await ctx.tx.floorPlanVersion.findFirst({
        where: { planId: ctx.plan.id, reason: 'export' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (last?.revision === ctx.current()) return toVersionDto(last);
      return toVersionDto(await this.snapshot(ctx, 'export', userId));
    });
  }

  async preview(ref: FloorRef, versionId: string): Promise<VersionPreviewDto> {
    const plan = await this.store.find(ref.weddingId, ref.eventId);
    const version = await this.db.floorPlanVersion.findFirst({
      where: { id: versionId, planId: plan.id },
    });
    if (!version) throw new AppError('not_found');
    const { weddingTables: _, ...snapshot } = snapshotOf(version);
    const invited = await this.invitedIds(this.db, ref);
    return {
      ...toVersionDto(version),
      ...snapshot,
      parts: readHallParts(snapshot.parts),
      missingGuestIds: snapshot.assignments.map((a) => a.guestId).filter((id) => !invited.has(id)),
    };
  }

  remove(ref: FloorRef, user: User, versionId: string): Promise<void> {
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      const { count } = await ctx.tx.floorPlanVersion.deleteMany({
        where: { id: versionId, planId: ctx.plan.id },
      });
      if (count === 0) throw new AppError('not_found');
      await this.record(ctx, user, 'floor.version_deleted', versionId);
    });
  }

  /**
   * The old state becomes a new revision. Guests who are gone are skipped; guests seated since
   * the version was saved go to the "lost their seat" list.
   */
  async restore(ref: FloorRef, user: User, versionId: string): Promise<RestoreResultDto> {
    const wedding = await this.plans.forWedding(ref.weddingId);
    const maxTables = wedding.limits.maxTables;
    const run = async (ctx: PlanTx) => {
      const version = await ctx.tx.floorPlanVersion.findFirst({
        where: { id: versionId, planId: ctx.plan.id },
      });
      if (!version) throw new AppError('not_found');
      const snapshot = snapshotOf(version);
      await this.store.assertTableRoom(
        ctx,
        ref.weddingId,
        maxTables,
        snapshot.elements.filter((e) => isTableType(e.type)).length,
        {
          excludePlanId: ctx.plan.id,
          allowance: Math.max(
            await this.store.countTables(ctx, ref.weddingId),
            snapshot.weddingTables ?? 0,
          ),
        },
      );
      const backup = await this.snapshot(ctx, 'before_restore', user.id);
      const revision = ctx.revision();
      await ctx.tx.floorPlan.update({
        where: { id: ctx.plan.id },
        data: {
          widthCm: snapshot.widthCm,
          heightCm: snapshot.heightCm,
          gridCm: snapshot.gridCm,
          parts: readHallParts(snapshot.parts),
          settingsRevision: revision,
        },
      });
      const labels = await this.restoreElements(ctx, snapshot.elements);
      const skippedGuestIds = await this.restoreSeats(ctx, snapshot.assignments, labels);
      await this.restoreRules(ctx, snapshot.rules);
      await this.record(ctx, user, 'floor.version_restored', versionId);
      return {
        revision,
        previousRevision: ctx.previous,
        backupVersionId: backup.id,
        skippedGuestIds,
      };
    };
    return this.store.write(ref.weddingId, ref.eventId, run, { lockWedding: maxTables !== null });
  }

  private record(ctx: PlanTx, user: User, action: string, versionId: string) {
    return this.activity.record(
      {
        weddingId: ctx.plan.weddingId,
        actor: { type: 'user', userId: user.id, label: user.name },
        action,
        entityType: 'floor_plan_version',
        entityId: versionId,
      },
      ctx.tx,
    );
  }

  private async invitedIds(client: Db | Prisma.TransactionClient, ref: FloorRef) {
    const guests = await invitedGuests(client, ref.weddingId, ref.eventId);
    return new Set(guests.map((g) => g.id));
  }

  /** Also for a module that is about to overwrite a plan inside its own write. */
  async snapshot(
    ctx: PlanTx,
    reason: PlanVersionReason,
    userId: string | undefined,
    name?: string,
  ): Promise<FloorPlanVersion> {
    const { id: planId, weddingId, eventId } = ctx.plan;
    const plan = await ctx.tx.floorPlan.findUniqueOrThrow({ where: { id: planId } });
    const elements = await ctx.tx.floorElement.findMany({
      where: { planId, deletedAt: null },
      orderBy: [{ zIndex: 'asc' }, { createdAt: 'asc' }],
    });
    const assignments = await ctx.tx.seatAssignment.findMany({
      where: { eventId, AND: HELD },
      orderBy: { guestId: 'asc' },
    });
    const rules = await ctx.tx.seatingRule.findMany({
      where: { eventId, deletedAt: null },
      include: { members: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const snapshot: Snapshot = {
      widthCm: plan.widthCm,
      heightCm: plan.heightCm,
      gridCm: plan.gridCm,
      parts: readHallParts(plan.parts),
      elements: elements.map(toElementDto),
      assignments: assignments.map(toAssignmentDto),
      rules: rules.map(toRuleDto),
      weddingTables: await this.store.countTables(ctx, weddingId),
    };
    const version = await ctx.tx.floorPlanVersion.create({
      data: {
        weddingId,
        planId,
        name,
        reason,
        revision: ctx.current(),
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
        createdByUserId: userId,
      },
    });
    const old = await ctx.tx.floorPlanVersion.findMany({
      where: { planId, reason: { not: 'manual' } },
      select: { id: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: MAX_AUTOMATIC_VERSIONS,
    });
    if (old.length > 0) {
      await ctx.tx.floorPlanVersion.deleteMany({ where: { id: { in: old.map((v) => v.id) } } });
    }
    return version;
  }

  /** Returns the table number of every element of the plan after the restore. */
  private async restoreElements(ctx: PlanTx, elements: ElementDto[]) {
    const { id: planId, weddingId } = ctx.plan;
    const revision = ctx.revision();
    const existing = await ctx.tx.floorElement.findMany({ where: { planId } });
    const known = new Set(existing.map((e) => e.id));
    const kept = new Set(elements.map((e) => e.id));
    await ctx.tx.floorElement.updateMany({
      where: { planId, deletedAt: null, id: { notIn: [...kept] } },
      data: { deletedAt: new Date(), revision },
    });
    for (const { id, deleted: _, revision: __, shapeParams, ...element } of elements) {
      const data = {
        ...element,
        shapeParams: shapeParams as Record<string, number | boolean>,
        deletedAt: null,
        revision,
      };
      if (known.has(id)) await ctx.tx.floorElement.update({ where: { id }, data });
      else await ctx.tx.floorElement.create({ data: { ...data, id, planId, weddingId } });
    }
    return new Map([...existing, ...elements].map((e) => [e.id, e.tableLabel]));
  }

  private async restoreSeats(
    ctx: PlanTx,
    saved: SeatAssignmentDto[],
    labels: ReadonlyMap<string, string | null>,
  ): Promise<string[]> {
    const { eventId, weddingId } = ctx.plan;
    const invited = await this.invitedIds(ctx.tx, { weddingId, eventId });
    const states = new Map<string, SeatState>(
      saved.filter((a) => invited.has(a.guestId)).map((a) => [a.guestId, a]),
    );
    const current = await ctx.tx.seatAssignment.findMany({ where: { eventId, AND: HELD } });
    for (const row of current) {
      if (states.has(row.guestId)) continue;
      states.set(row.guestId, {
        guestId: row.guestId,
        seat: null,
        displacedFrom: row.elementId
          ? {
              elementId: row.elementId,
              seatIndex: row.seatIndex!,
              label: labels.get(row.elementId) ?? null,
            }
          : toAssignmentDto(row).displacedFrom,
      });
    }
    await writeSeats(ctx, [...states.values()]);
    return saved.map((a) => a.guestId).filter((id) => !invited.has(id));
  }

  private async restoreRules(ctx: PlanTx, saved: RuleDto[]): Promise<void> {
    const { eventId, weddingId } = ctx.plan;
    const revision = ctx.revision();
    const existing = await ctx.tx.seatingRule.findMany({ where: { eventId } });
    const known = new Set(existing.map((r) => r.id));
    const memberIds = saved.flatMap((rule) => rule.members);
    const guests = await ctx.tx.guest.findMany({
      where: {
        weddingId,
        deletedAt: null,
        id: { in: memberIds.flatMap((m) => ('guestId' in m ? [m.guestId] : [])) },
      },
      select: { id: true },
    });
    const households = await ctx.tx.household.findMany({
      where: {
        weddingId,
        deletedAt: null,
        id: { in: memberIds.flatMap((m) => ('householdId' in m ? [m.householdId] : [])) },
      },
      select: { id: true },
    });
    const alive = new Set([...guests, ...households].map((row) => row.id));
    const restored = saved
      .map((rule) => ({
        ...rule,
        members: rule.members.filter((m) => alive.has('guestId' in m ? m.guestId : m.householdId)),
      }))
      .filter((rule) => rule.members.length >= 2);
    await ctx.tx.seatingRule.updateMany({
      where: { eventId, deletedAt: null, id: { notIn: restored.map((r) => r.id) } },
      data: { deletedAt: new Date(), revision },
    });
    for (const { id, type, members } of restored) {
      if (known.has(id)) {
        await ctx.tx.seatingRuleMember.deleteMany({ where: { ruleId: id } });
        await ctx.tx.seatingRule.update({
          where: { id },
          data: { type, deletedAt: null, revision, members: { create: members } },
        });
      } else {
        await ctx.tx.seatingRule.create({
          data: { id, weddingId, eventId, type, revision, members: { create: members } },
        });
      }
    }
  }
}

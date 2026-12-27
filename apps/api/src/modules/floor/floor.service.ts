import { Inject, Injectable } from '@nestjs/common';
import {
  elementShapeSchema,
  type bulkMoveSchema,
  type BulkMoveResultDto,
  type createElementSchema,
  type createPlanSchema,
  type ElementResultDto,
  type FloorChangesDto,
  type FloorPayloadDto,
  type patchElementSchema,
  type patchPlanSchema,
  type PlanResultDto,
} from '@wp/core/contracts/floor';
import { AppError } from '@wp/core/errors';
import {
  DEFAULT_SIZE,
  defaultSeats,
  isTableType,
  maxSeats,
  minSize,
  outOfHall,
  paramsOf,
  resizedSeatCount,
  TABLE_TYPES,
  type ElementType,
  type ShapeParams,
} from '@wp/core/floor';
import { can } from '@wp/core/policy';
import type { Db, FloorElement, Prisma, User } from '@wp/db';
import type { z } from 'zod';
import type { WeddingContext } from '../../access/types.js';
import { parseWith } from '../../common/zod.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import {
  declinedSeated,
  displaceSeats,
  HELD,
  invitedGuests,
  relayoutSeats,
  reseatDisplaced,
  staleGuestIds,
} from '../seating/assignments.js';
import { toAssignmentDto, toElementDto, toPlanDto, toRuleDto } from './mapping.js';
import { PlanStore, type PlanTx } from './plan-store.js';

const MAX_ELEMENTS_PER_PLAN = 500;
const COPY_OFFSET_CM = 40;
const DELETED = 'floor.element_deleted';

export interface FloorRef {
  weddingId: string;
  eventId: string;
}

interface Shape {
  type: ElementType;
  w: number;
  h: number;
  shapeParams: ShapeParams;
}

type ShapeInput = Omit<Shape, 'shapeParams'> & { shapeParams?: Record<string, number | boolean> };

/** Validates the shape and picks the seat count: the requested one or what the fallback gives. */
function checkShape(
  input: ShapeInput,
  requested: number | undefined,
  fallback: (shape: Shape) => number,
): Shape & { seatCount: number } {
  const shape = parseWith(elementShapeSchema, { ...input, seatCount: 0 });
  return parseWith(elementShapeSchema, {
    ...shape,
    seatCount: requested ?? fallback(shape),
  }) as Shape & { seatCount: number };
}

/** A round table has one size; whichever side was sent sets both. */
const sized = (type: ElementType, w: number | undefined, h: number | undefined) =>
  type === 'round' ? { w: w ?? h, h: h ?? w } : { w, h };

function merged(current: FloorElement, patch: z.output<typeof patchElementSchema>) {
  const type = patch.type ?? current.type;
  const typeChanged = type !== current.type;
  if (typeChanged && !(isTableType(type) && isTableType(current.type))) {
    throw new AppError('validation_failed', 'Only tables can change their shape', [
      { path: 'type', message: 'not_a_table' },
    ]);
  }
  const shapeParams = typeChanged
    ? patch.shapeParams
    : { ...(current.shapeParams as Record<string, number | boolean>), ...patch.shapeParams };
  const requested = sized(type, patch.w, patch.h);
  let w = requested.w ?? current.w;
  let h = requested.h ?? current.h;
  if (typeChanged && patch.w === undefined && patch.h === undefined) {
    const min = minSize(type, shapeParams as ShapeParams | undefined);
    if (type === 'round') w = h = Math.max(min.w, Math.min(w, h));
    else if (w < min.w || h < min.h) ({ w, h } = DEFAULT_SIZE[type]);
  }
  // Guests who no longer fit go to the "lost their seat" list.
  const shape = checkShape({ type, w, h, shapeParams }, patch.seatCount, (s) =>
    Math.min(resizedSeatCount(toElementDto(current), s), maxSeats(s)),
  );
  const table = isTableType(type);
  return {
    ...shape,
    shapeParams: shape.shapeParams as Record<string, number | boolean>,
    x: patch.x ?? current.x,
    y: patch.y ?? current.y,
    rotation: patch.rotation ?? current.rotation,
    tableLabel: table
      ? patch.tableLabel === undefined
        ? current.tableLabel
        : patch.tableLabel
      : null,
    text: table ? null : patch.text === undefined ? current.text : patch.text,
    locked: patch.locked ?? current.locked,
    zIndex: patch.zIndex ?? current.zIndex,
  };
}

@Injectable()
export class FloorService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly store: PlanStore,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
  ) {}

  /** Creates the plan of an event once; later calls return it unchanged. */
  async ensure(
    context: WeddingContext,
    ref: FloorRef,
    input: z.output<typeof createPlanSchema>,
  ): Promise<FloorPayloadDto> {
    await this.store.assertEvent(ref.weddingId, ref.eventId);
    await this.db.floorPlan.createMany({
      data: [{ ...ref, ...input }],
      skipDuplicates: true,
    });
    return this.payload(context, ref);
  }

  async payload(context: WeddingContext, ref: FloorRef): Promise<FloorPayloadDto> {
    const { weddingId, eventId } = ref;
    const [wedding] = await Promise.all([
      this.plans.forWedding(weddingId),
      this.releaseStale(context, ref),
    ]);
    return this.store.read(async (tx) => {
      const plan = await this.store.find(weddingId, eventId, tx);
      const elements = await tx.floorElement.findMany({
        where: { planId: plan.id, deletedAt: null },
        orderBy: [{ zIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      });
      const assignments = await tx.seatAssignment.findMany({
        where: { eventId, AND: HELD },
        orderBy: { guestId: 'asc' },
      });
      const rules = await tx.seatingRule.findMany({
        where: { eventId, deletedAt: null },
        include: { members: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const invited = await invitedGuests(tx, weddingId, eventId);
      const tables = await this.store.readOnlyTables(weddingId, wedding.limits.maxTables, tx);
      const households = new Map(invited.map((g) => [g.householdId, g.householdName]));
      // A read that may not write leaves released seats in place, so they are filtered here.
      const known = new Set(invited.map((g) => g.id));
      return {
        plan: toPlanDto(plan),
        elements: elements.map(toElementDto),
        guests: invited.map(({ householdName: _, ...guest }) => guest),
        households: [...households].map(([id, name]) => ({ id, name })),
        assignments: assignments.filter((a) => known.has(a.guestId)).map(toAssignmentDto),
        rules: rules.map(toRuleDto),
        limits: {
          maxTables: wedding.limits.maxTables,
          tables: tables.total,
          readOnlyElementIds: [...tables.ids],
          seatingRules: wedding.features.seatingRules,
          autoseat: wedding.features.autoseat,
        },
        canWrite: can(context.facts, 'seating', 'write'),
      };
    });
  }

  async changes(context: WeddingContext, ref: FloorRef, since: number): Promise<FloorChangesDto> {
    const { weddingId, eventId } = ref;
    await this.releaseStale(context, ref);
    return this.store.read(async (tx) => {
      const plan = await this.store.find(weddingId, eventId, tx);
      const changed = { revision: { gt: since } };
      const quiet = plan.revision <= since;
      const elements = quiet
        ? []
        : await tx.floorElement.findMany({
            where: { planId: plan.id, ...changed },
            orderBy: [{ revision: 'asc' }, { id: 'asc' }],
          });
      const assignments = quiet
        ? []
        : await tx.seatAssignment.findMany({
            where: { eventId, ...changed },
            orderBy: [{ revision: 'asc' }, { guestId: 'asc' }],
          });
      const rules = quiet
        ? []
        : await tx.seatingRule.findMany({
            where: { eventId, ...changed },
            include: { members: true },
            orderBy: [{ revision: 'asc' }, { id: 'asc' }],
          });
      return {
        revision: plan.revision,
        plan: toPlanDto(plan),
        elements: elements.map(toElementDto),
        assignments: assignments.map(toAssignmentDto),
        rules: rules.map(toRuleDto),
        declinedSeated: await declinedSeated(tx, eventId),
      };
    });
  }

  async resize(
    ref: FloorRef,
    user: User,
    ifMatch: number,
    patch: z.output<typeof patchPlanSchema>,
  ): Promise<PlanResultDto> {
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      if (ctx.plan.settingsRevision !== ifMatch) {
        throw new AppError('stale_version', 'The hall was changed', { plan: toPlanDto(ctx.plan) });
      }
      const plan = await ctx.tx.floorPlan.update({
        where: { id: ctx.plan.id },
        data: { ...patch, settingsRevision: ctx.revision() },
      });
      const elements = await ctx.tx.floorElement.findMany({
        where: { planId: plan.id, deletedAt: null },
      });
      await this.record(ctx, user, 'floor.resized', plan.id, patch);
      const hall = toPlanDto(plan);
      return {
        previousRevision: ctx.previous,
        plan: { ...hall, revision: ctx.current() },
        outOfHall: elements
          .filter((e) => outOfHall(toElementDto(e), hall).length > 0)
          .map((e) => e.id),
      };
    });
  }

  async create(
    ref: FloorRef,
    user: User,
    input: z.output<typeof createElementSchema>,
  ): Promise<ElementResultDto> {
    const wedding = await this.plans.forWedding(ref.weddingId);
    const { type } = input;
    const table = isTableType(type);
    const requested = sized(type, input.w, input.h);
    const shape = checkShape(
      {
        type,
        w: requested.w ?? DEFAULT_SIZE[type].w,
        h: requested.h ?? DEFAULT_SIZE[type].h,
        shapeParams: input.shapeParams,
      },
      input.seatCount,
      defaultSeats,
    );
    const maxTables = table ? wedding.limits.maxTables : null;
    const run = async (ctx: PlanTx) => {
      const retried = input.id && (await this.created(ctx, input.id));
      if (retried) return retried;
      await this.assertRoom(ctx, ref.weddingId, maxTables);
      const top = await ctx.tx.floorElement.aggregate({
        where: { planId: ctx.plan.id, deletedAt: null },
        _max: { zIndex: true },
      });
      const label =
        input.tableLabel === undefined && table ? await this.nextLabel(ctx) : input.tableLabel;
      return this.insert(ctx, user, 'floor.element_created', {
        id: input.id,
        ...shape,
        shapeParams: paramsOf(shape) as Record<string, number | boolean>,
        x: input.x,
        y: input.y,
        rotation: input.rotation ?? 0,
        tableLabel: table ? (label ?? null) : null,
        text: table ? null : (input.text ?? null),
        locked: input.locked ?? false,
        zIndex: input.zIndex ?? (top._max.zIndex ?? -1) + 1,
      });
    };
    return this.store.write(ref.weddingId, ref.eventId, run, { lockWedding: maxTables !== null });
  }

  /** The copy keeps the table number; duplicates are flagged before printing. */
  async duplicate(
    ref: FloorRef,
    user: User,
    elementId: string,
    id: string | undefined,
  ): Promise<ElementResultDto> {
    const wedding = await this.plans.forWedding(ref.weddingId);
    const run = async (ctx: PlanTx) => {
      const retried = id && (await this.created(ctx, id));
      if (retried) return retried;
      const source = await this.element(ctx, elementId);
      if (source.deletedAt) throw new AppError('not_found');
      await this.assertRoom(
        ctx,
        ref.weddingId,
        isTableType(source.type) ? wedding.limits.maxTables : null,
      );
      const { type, w, h, seatCount, tableLabel, text, rotation, zIndex } = source;
      return this.insert(ctx, user, 'floor.element_duplicated', {
        id,
        type,
        w,
        h,
        seatCount,
        tableLabel,
        text,
        rotation,
        zIndex,
        shapeParams: source.shapeParams as Record<string, number | boolean>,
        x: source.x + COPY_OFFSET_CM,
        y: source.y + COPY_OFFSET_CM,
        locked: false,
      });
    };
    const lockWedding = wedding.limits.maxTables !== null;
    return this.store.write(ref.weddingId, ref.eventId, run, { lockWedding });
  }

  async update(
    ref: FloorRef,
    user: User,
    elementId: string,
    ifMatch: number,
    patch: z.output<typeof patchElementSchema>,
  ): Promise<ElementResultDto> {
    const wedding = await this.plans.forWedding(ref.weddingId);
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      const current = await this.fresh(ctx, elementId, ifMatch, false);
      await this.store.assertWritable(ctx, ref.weddingId, wedding.limits.maxTables, [elementId]);
      const next = merged(current, patch);
      const revision = ctx.revision();
      const element = await ctx.tx.floorElement.update({
        where: { id: elementId },
        data: { ...next, revision },
      });
      const assignments = await relayoutSeats(ctx, toElementDto(current), toElementDto(element));
      if (element.seatCount > current.seatCount) {
        assignments.push(...(await reseatDisplaced(ctx, element)));
      }
      await this.record(ctx, user, 'floor.element_updated', elementId, {
        fields: Object.keys(patch),
      });
      return this.result(ctx, element, assignments);
    });
  }

  async remove(
    ref: FloorRef,
    user: User,
    elementId: string,
    ifMatch: number,
  ): Promise<ElementResultDto> {
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      await this.fresh(ctx, elementId, ifMatch, false);
      const tables = await this.store.countTables(ctx, ref.weddingId);
      const revision = ctx.revision();
      const element = await ctx.tx.floorElement.update({
        where: { id: elementId },
        data: { deletedAt: new Date(), revision },
      });
      const assignments = await displaceSeats(ctx, element);
      // Undo may return to this count, even if a downgrade has lowered the limit since.
      await this.record(ctx, user, DELETED, elementId, { tables });
      return this.result(ctx, element, assignments);
    });
  }

  /** Undo of a deletion: the same id comes back and its guests return to free seats. */
  async restore(
    ref: FloorRef,
    user: User,
    elementId: string,
    ifMatch: number,
  ): Promise<ElementResultDto> {
    const wedding = await this.plans.forWedding(ref.weddingId);
    const run = async (ctx: PlanTx) => {
      const current = await this.fresh(ctx, elementId, ifMatch, true);
      await this.assertRoom(
        ctx,
        ref.weddingId,
        isTableType(current.type) ? wedding.limits.maxTables : null,
        await this.tablesBeforeDeletion(ctx, elementId),
      );
      const revision = ctx.revision();
      const element = await ctx.tx.floorElement.update({
        where: { id: elementId },
        data: { deletedAt: null, revision },
      });
      const assignments = await reseatDisplaced(ctx, element);
      await this.record(ctx, user, 'floor.element_restored', elementId);
      return this.result(ctx, element, assignments);
    };
    const lockWedding = wedding.limits.maxTables !== null;
    return this.store.write(ref.weddingId, ref.eventId, run, { lockWedding });
  }

  /** Group drag, alignment and distribution: all elements move or none does. */
  async move(
    ref: FloorRef,
    user: User,
    { moves }: z.output<typeof bulkMoveSchema>,
  ): Promise<BulkMoveResultDto> {
    const wedding = await this.plans.forWedding(ref.weddingId);
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      const ids = moves.map((m) => m.id);
      const rows = await ctx.tx.floorElement.findMany({
        where: { planId: ctx.plan.id, id: { in: ids } },
      });
      if (rows.length !== ids.length) throw new AppError('not_found');
      const byId = new Map(rows.map((row) => [row.id, row]));
      const stale = moves
        .map((m) => ({ move: m, row: byId.get(m.id)! }))
        .filter(({ move, row }) => row.deletedAt || row.revision !== move.revision);
      if (stale.length > 0) {
        throw new AppError('stale_version', 'Elements were changed', {
          elements: stale.map(({ row }) => toElementDto(row)),
        });
      }
      await this.store.assertWritable(ctx, ref.weddingId, wedding.limits.maxTables, ids);
      const revision = ctx.revision();
      const elements = [];
      for (const { id, x, y, rotation } of moves) {
        const row = await ctx.tx.floorElement.update({
          where: { id },
          data: { x, y, rotation, revision },
        });
        elements.push(toElementDto(row));
      }
      await this.record(ctx, user, 'floor.elements_moved', ctx.plan.id, { count: moves.length });
      return { revision, previousRevision: ctx.previous, elements };
    });
  }

  private result(
    ctx: PlanTx,
    element: FloorElement,
    assignments: ElementResultDto['assignments'],
  ): ElementResultDto {
    return {
      revision: ctx.current(),
      previousRevision: ctx.previous,
      element: toElementDto(element),
      assignments,
    };
  }

  /** The element an earlier attempt of this request created under the client's id. */
  private async created(ctx: PlanTx, id: string): Promise<ElementResultDto | null> {
    const element = await ctx.tx.floorElement.findUnique({ where: { id } });
    if (!element) return null;
    if (element.planId !== ctx.plan.id) throw new AppError('conflict');
    return this.result(ctx, element, []);
  }

  private async tablesBeforeDeletion(ctx: PlanTx, elementId: string): Promise<number> {
    const entry = await ctx.tx.activityLog.findFirst({
      where: { entityType: 'floor_element', entityId: elementId, action: DELETED },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { meta: true },
    });
    return (entry?.meta as { tables?: number } | null)?.tables ?? 0;
  }

  /** Reads tidy up only for callers who may write: a read-only wedding stays untouched. */
  private async releaseStale(context: WeddingContext, ref: FloorRef): Promise<void> {
    if (!can(context.facts, 'seating', 'write')) return;
    if ((await staleGuestIds(this.db, ref.eventId)).length === 0) return;
    // The write itself releases them.
    await this.store.write(ref.weddingId, ref.eventId, async () => undefined);
  }

  private async element(ctx: PlanTx, elementId: string): Promise<FloorElement> {
    const element = await ctx.tx.floorElement.findFirst({
      where: { id: elementId, planId: ctx.plan.id },
    });
    if (!element) throw new AppError('not_found');
    return element;
  }

  /** The element the caller saw; anything else answers with what is there now. */
  private async fresh(
    ctx: PlanTx,
    elementId: string,
    ifMatch: number,
    deleted: boolean,
  ): Promise<FloorElement> {
    const element = await this.element(ctx, elementId);
    if (element.revision !== ifMatch || (element.deletedAt !== null) !== deleted) {
      throw new AppError('stale_version', 'The element was changed', {
        element: toElementDto(element),
      });
    }
    return element;
  }

  private async assertRoom(
    ctx: PlanTx,
    weddingId: string,
    maxTables: number | null,
    allowance = 0,
  ) {
    const count = await ctx.tx.floorElement.count({
      where: { planId: ctx.plan.id, deletedAt: null },
    });
    this.plans.assertWithinLimit(MAX_ELEMENTS_PER_PLAN, count, 'elements');
    await this.store.assertTableRoom(ctx, weddingId, maxTables, 1, { allowance });
  }

  private async nextLabel(ctx: PlanTx): Promise<string> {
    const tables = await ctx.tx.floorElement.findMany({
      where: { planId: ctx.plan.id, deletedAt: null, type: { in: [...TABLE_TYPES] } },
      select: { tableLabel: true },
    });
    const numbers = tables.map((t) => Number(t.tableLabel)).filter(Number.isInteger);
    return String(Math.max(0, ...numbers) + 1);
  }

  private async insert(
    ctx: PlanTx,
    user: User,
    action: string,
    data: ReturnType<typeof merged> & { id?: string },
  ): Promise<ElementResultDto> {
    const revision = ctx.revision();
    const element = await ctx.tx.floorElement.create({
      data: { ...data, weddingId: ctx.plan.weddingId, planId: ctx.plan.id, revision },
    });
    await this.record(ctx, user, action, element.id);
    return this.result(ctx, element, []);
  }

  private record(
    ctx: PlanTx,
    user: User,
    action: string,
    entityId: string,
    meta?: Prisma.InputJsonValue,
  ) {
    return this.activity.record(
      {
        weddingId: ctx.plan.weddingId,
        actor: { type: 'user', userId: user.id, label: user.name },
        action,
        entityType: entityId === ctx.plan.id ? 'floor_plan' : 'floor_element',
        entityId,
        meta,
      },
      ctx.tx,
    );
  }
}

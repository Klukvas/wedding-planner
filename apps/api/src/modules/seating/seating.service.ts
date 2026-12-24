import { Inject, Injectable } from '@nestjs/common';
import type {
  AutoseatProposalDto,
  ReleaseResultDto,
  RuleResultDto,
  seatAtTableSchema,
  seatingBatchSchema,
  SeatingResultDto,
  ruleSchema,
  ViolationsDto,
} from '@wp/core/contracts/seating';
import type { RevisionDto } from '@wp/core/contracts/floor';
import { AppError } from '@wp/core/errors';
import { isTableType, seatsOf, TABLE_TYPES } from '@wp/core/floor';
import { can } from '@wp/core/policy';
import {
  autoseat,
  evaluateRules,
  pickSeats,
  sameSeat,
  seatKey,
  type SeatRef,
} from '@wp/core/seating';
import type { Db, FloorElement, User } from '@wp/db';
import type { z } from 'zod';
import type { WeddingContext } from '../../access/types.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import type { FloorRef } from '../floor/floor.service.js';
import { toAssignmentDto, toElementDto, toRuleDto } from '../floor/mapping.js';
import { PlanStore, type PlanTx } from '../floor/plan-store.js';
import {
  declinedSeated,
  invitedGuests,
  staleGuestIds,
  writeSeats,
  type SeatState,
} from './assignments.js';

type Batch = z.output<typeof seatingBatchSchema>;
type AtTable = z.output<typeof seatAtTableSchema>;

/** A rule as the caller saw it. */
interface SeenRule {
  id: string;
  revision: number;
}

@Injectable()
export class SeatingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly store: PlanStore,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
  ) {}

  /** Atomic: every guest is still where the editor saw them and every target seat is free. */
  async batch(ref: FloorRef, user: User, batch: Batch): Promise<SeatingResultDto> {
    const wedding = await this.plans.forWedding(ref.weddingId);
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      if (batch.expectedRevision !== undefined && batch.expectedRevision !== ctx.plan.revision) {
        throw new AppError('stale_version', 'The plan was changed', {
          revision: ctx.plan.revision,
        });
      }
      const ids = batch.ops.map((op) => op.guestId);
      await this.assertInvited(ctx, ids);
      const rows = await ctx.tx.seatAssignment.findMany({
        where: { eventId: ref.eventId, guestId: { in: ids } },
      });
      const current = new Map(rows.map((row) => [row.guestId, toAssignmentDto(row)]));
      const seatNow = (guestId: string) => current.get(guestId)?.seat ?? null;
      if (batch.ops.some((op) => !sameSeat(op.expect, seatNow(op.guestId)))) {
        throw new AppError('stale_version', 'Seats were changed', {
          revision: ctx.plan.revision,
          assignments: ids.map(
            (guestId) => current.get(guestId) ?? { guestId, seat: null, displacedFrom: null },
          ),
        });
      }
      // Unchanged guests are skipped, except those leaving the "lost their seat" list.
      const changes = batch.ops.filter(
        (op) =>
          !sameSeat(op.to, seatNow(op.guestId)) ||
          (op.to === null && current.get(op.guestId)?.displacedFrom),
      );
      const targets = changes.flatMap((op) =>
        op.to ? [{ guestId: op.guestId, seat: op.to }] : [],
      );
      await this.assertTargets(ctx, wedding.limits.maxTables, targets, ids);
      const written = await writeSeats(
        ctx,
        changes.map((op) => ({ guestId: op.guestId, seat: op.to, displacedFrom: null })),
      );
      if (written.length > 0) await this.record(ctx, user, 'seating.changed', written.length);
      const after = new Map(written.map((a) => [a.guestId, a]));
      return {
        revision: ctx.current(),
        previousRevision: ctx.previous,
        assignments: ids.map(
          (guestId) =>
            after.get(guestId) ??
            current.get(guestId) ?? { guestId, seat: null, displacedFrom: null },
        ),
      };
    });
  }

  /** Seats a guest on the first free seat, or a family on free seats close to each other. */
  async seatAtTable(ref: FloorRef, user: User, input: AtTable): Promise<SeatingResultDto> {
    const wedding = await this.plans.forWedding(ref.weddingId);
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      const table = await this.table(ctx, input.elementId);
      await this.store.assertWritable(ctx, ref.weddingId, wedding.limits.maxTables, [table.id]);
      const members = await invitedGuests(
        ctx.tx,
        ref.weddingId,
        ref.eventId,
        input.guestId ? { id: input.guestId } : { householdId: input.householdId },
      );
      const family = input.guestId ? members : members.filter((g) => g.rsvp !== 'declined');
      if (members.length === 0) await this.rejectUnknown(ctx, input);

      const atTable = await ctx.tx.seatAssignment.findMany({
        where: { eventId: ref.eventId, elementId: table.id },
      });
      const here = new Set(atTable.map((row) => row.guestId));
      const moving = family.filter((g) => !here.has(g.id));
      if (input.expected) {
        await this.assertExpected(
          ctx,
          input.expected,
          moving.map((g) => g.id),
        );
      }
      const positions = seatsOf(toElementDto(table));
      const occupied = new Set(atTable.map((row) => row.seatIndex!));
      const free = positions.filter((s) => !occupied.has(s.index)).map((s) => s.index);
      if (free.length < moving.length) {
        throw new AppError('not_enough_seats', 'Not enough free seats', {
          free: free.length,
          needed: moving.length,
        });
      }
      // One guest takes the first free chair; a family sits close to its members already there.
      const near = positions.filter((seat) =>
        atTable.some(
          (row) => row.seatIndex === seat.index && family.some((g) => g.id === row.guestId),
        ),
      );
      const indexes = input.guestId ? free : pickSeats(positions, occupied, moving.length, near)!;
      const written = await writeSeats(
        ctx,
        moving.map((guest, i) => ({
          guestId: guest.id,
          seat: { elementId: table.id, seatIndex: indexes[i]! },
          displacedFrom: null,
        })),
      );
      if (written.length > 0) await this.record(ctx, user, 'seating.changed', written.length);
      const unchanged = atTable
        .filter((row) => family.some((g) => g.id === row.guestId))
        .map(toAssignmentDto);
      return {
        revision: ctx.current(),
        previousRevision: ctx.previous,
        assignments: [...written, ...unchanged],
      };
    });
  }

  /** Frees every seat still held by a guest who declined. */
  releaseDeclined(ref: FloorRef, user: User): Promise<ReleaseResultDto> {
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      const ids = await declinedSeated(ctx.tx, ref.eventId);
      const assignments = await writeSeats(
        ctx,
        ids.map((guestId): SeatState => ({ guestId, seat: null, displacedFrom: null })),
      );
      if (ids.length > 0) await this.record(ctx, user, 'seating.declined_released', ids.length);
      return {
        revision: ctx.current(),
        previousRevision: ctx.previous,
        released: ids.length,
        assignments,
      };
    });
  }

  async violations(context: WeddingContext, ref: FloorRef): Promise<ViolationsDto> {
    const { plan, guests, placements, rules } = await this.load(
      ref,
      can(context.facts, 'seating', 'write'),
    );
    return {
      revision: plan.revision,
      violations: evaluateRules(
        rules,
        guests,
        placements,
        new Set(guests.filter((g) => g.rsvp === 'declined').map((g) => g.id)),
      ),
    };
  }

  /** Computes, never writes: the editor applies the operations with the batch route. */
  async propose(ref: FloorRef, reseat: boolean): Promise<AutoseatProposalDto> {
    await this.plans.assertFeature(ref.weddingId, 'autoseat');
    const { plan, elements, guests, placements, rules } = await this.load(ref, true);
    const result = autoseat({
      reseat,
      rules,
      placements,
      tables: elements
        .filter((e) => isTableType(e.type))
        .map((e) => ({
          id: e.id,
          label: e.tableLabel,
          locked: e.locked,
          seats: seatsOf(toElementDto(e)),
        })),
      guests: guests.map((g) => ({
        id: g.id,
        householdId: g.householdId,
        ageGroup: g.ageGroup,
        side: g.side,
        group: g.groupName,
        declined: g.rsvp === 'declined',
      })),
    });
    const before = new Map(
      placements.map(({ guestId, elementId, seatIndex }) => [guestId, { elementId, seatIndex }]),
    );
    const op = (guestId: string, to: SeatRef | null) => ({
      guestId,
      expect: before.get(guestId) ?? null,
      to,
    });
    return {
      revision: plan.revision,
      ops: [
        ...result.placements.map(({ guestId, elementId, seatIndex }) =>
          op(guestId, { elementId, seatIndex }),
        ),
        ...result.removed.map((guestId) => op(guestId, null)),
      ],
      unseated: result.unseated,
      unmet: result.unmet,
    };
  }

  async saveRule(
    ref: FloorRef,
    user: User,
    input: z.output<typeof ruleSchema>,
    seen?: SeenRule,
  ): Promise<RuleResultDto> {
    await this.plans.assertFeature(ref.weddingId, 'seatingRules');
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      const guestIds = input.members.flatMap((m) => ('guestId' in m ? [m.guestId] : []));
      const householdIds = input.members.flatMap((m) =>
        'householdId' in m ? [m.householdId] : [],
      );
      const own = { weddingId: ref.weddingId, deletedAt: null };
      const found =
        (await ctx.tx.guest.count({ where: { ...own, id: { in: guestIds } } })) +
        (await ctx.tx.household.count({ where: { ...own, id: { in: householdIds } } }));
      if (found !== input.members.length) throw new AppError('not_found');
      const ruleId = seen?.id;
      if (seen) await this.freshRule(ctx, seen);
      const revision = ctx.revision();
      const data = { type: input.type, revision, members: { create: input.members } };
      if (ruleId) await ctx.tx.seatingRuleMember.deleteMany({ where: { ruleId } });
      const row = ruleId
        ? await ctx.tx.seatingRule.update({
            where: { id: ruleId },
            data,
            include: { members: true },
          })
        : await ctx.tx.seatingRule.create({
            data: { ...data, weddingId: ref.weddingId, eventId: ref.eventId },
            include: { members: true },
          });
      await this.record(ctx, user, 'seating.rule_saved', input.members.length);
      return { revision, previousRevision: ctx.previous, rule: toRuleDto(row) };
    });
  }

  /** Allowed without the plan feature: it only removes a constraint. */
  removeRule(ref: FloorRef, user: User, seen: SeenRule): Promise<RevisionDto> {
    return this.store.write(ref.weddingId, ref.eventId, async (ctx) => {
      await this.freshRule(ctx, seen);
      const revision = ctx.revision();
      await ctx.tx.seatingRule.update({
        where: { id: seen.id },
        data: { deletedAt: new Date(), revision },
      });
      await this.record(ctx, user, 'seating.rule_deleted', 1);
      return { revision, previousRevision: ctx.previous };
    });
  }

  /** `release` is off for callers who may not write: their reads leave the plan untouched. */
  private async load(ref: FloorRef, release: boolean) {
    const { weddingId, eventId } = ref;
    if (release && (await staleGuestIds(this.db, eventId)).length > 0) {
      await this.store.write(weddingId, eventId, async () => undefined);
    }
    return this.store.read(async (tx) => {
      const plan = await this.store.find(weddingId, eventId, tx);
      const elements = await tx.floorElement.findMany({
        where: { planId: plan.id, deletedAt: null, type: { in: [...TABLE_TYPES] } },
      });
      const seated = await tx.seatAssignment.findMany({
        where: { eventId, elementId: { not: null } },
      });
      const rules = await tx.seatingRule.findMany({
        where: { eventId, deletedAt: null },
        include: { members: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const guests = await invitedGuests(tx, weddingId, eventId);
      const invited = new Set(guests.map((g) => g.id));
      return {
        plan,
        elements,
        guests,
        placements: seated
          .filter((row) => invited.has(row.guestId))
          .map((row) => ({
            guestId: row.guestId,
            elementId: row.elementId!,
            seatIndex: row.seatIndex!,
          })),
        rules: rules.map(toRuleDto),
      };
    });
  }

  private async assertInvited(ctx: PlanTx, guestIds: string[]): Promise<void> {
    const { weddingId, eventId } = ctx.plan;
    const invited = await invitedGuests(ctx.tx, weddingId, eventId, { id: { in: guestIds } });
    if (invited.length === guestIds.length) return;
    const own = await ctx.tx.guest.count({
      where: { weddingId, deletedAt: null, id: { in: guestIds } },
    });
    throw new AppError(own === guestIds.length ? 'guest_not_invited' : 'not_found');
  }

  /** Every guest about to move must be where the editor saw them. */
  private async assertExpected(
    ctx: PlanTx,
    expected: NonNullable<AtTable['expected']>,
    moving: string[],
  ): Promise<void> {
    const listed = new Set(expected.map((e) => e.guestId));
    const ids = [...new Set([...listed, ...moving])];
    const rows = await ctx.tx.seatAssignment.findMany({
      where: { eventId: ctx.plan.eventId, guestId: { in: ids } },
    });
    const current = new Map(rows.map((row) => [row.guestId, toAssignmentDto(row)]));
    const moved = expected.some((e) => !sameSeat(e.seat, current.get(e.guestId)?.seat ?? null));
    if (!moved && moving.every((id) => listed.has(id))) return;
    throw new AppError('stale_version', 'Seats were changed', {
      revision: ctx.plan.revision,
      assignments: ids.map(
        (guestId) => current.get(guestId) ?? { guestId, seat: null, displacedFrom: null },
      ),
    });
  }

  private async rejectUnknown(ctx: PlanTx, input: AtTable): Promise<never> {
    const own = { weddingId: ctx.plan.weddingId, deletedAt: null };
    const found = input.guestId
      ? await ctx.tx.guest.count({ where: { ...own, id: input.guestId } })
      : await ctx.tx.household.count({ where: { ...own, id: input.householdId } });
    throw new AppError(found ? 'guest_not_invited' : 'not_found');
  }

  private async assertTargets(
    ctx: PlanTx,
    maxTables: number | null,
    targets: { guestId: string; seat: SeatRef }[],
    moving: string[],
  ): Promise<void> {
    if (targets.length === 0) return;
    if (new Set(targets.map((t) => seatKey(t.seat))).size !== targets.length) {
      throw new AppError('validation_failed', 'Two guests on one seat', [
        { path: 'ops', message: 'duplicate_seat' },
      ]);
    }
    const elementIds = [...new Set(targets.map((t) => t.seat.elementId))];
    const elements = await ctx.tx.floorElement.findMany({
      where: { planId: ctx.plan.id, id: { in: elementIds } },
    });
    if (elements.length !== elementIds.length) throw new AppError('not_found');
    const byId = new Map(elements.map((e) => [e.id, e]));
    const gone = targets.filter(({ seat }) => {
      const element = byId.get(seat.elementId)!;
      return element.deletedAt !== null || seat.seatIndex >= element.seatCount;
    });
    if (gone.length > 0) {
      // The table was removed or made smaller since the editor saw it.
      throw new AppError('stale_version', 'The table was changed', {
        revision: ctx.plan.revision,
        elements: elements.map(toElementDto),
      });
    }
    await this.store.assertWritable(ctx, ctx.plan.weddingId, maxTables, elementIds);
    const blockers = await ctx.tx.seatAssignment.findMany({
      where: {
        eventId: ctx.plan.eventId,
        guestId: { notIn: moving },
        OR: targets.map(({ seat }) => seat),
      },
    });
    if (blockers.length > 0) {
      throw new AppError('seat_taken', 'The seat is taken', {
        revision: ctx.plan.revision,
        assignments: blockers.map(toAssignmentDto),
      });
    }
  }

  private async table(ctx: PlanTx, elementId: string): Promise<FloorElement> {
    const element = await ctx.tx.floorElement.findFirst({
      where: { id: elementId, planId: ctx.plan.id, type: { in: [...TABLE_TYPES] } },
    });
    if (!element) throw new AppError('not_found');
    if (element.deletedAt) {
      throw new AppError('stale_version', 'The table was removed', {
        element: toElementDto(element),
      });
    }
    return element;
  }

  private async freshRule(ctx: PlanTx, { id, revision }: SeenRule): Promise<void> {
    const rule = await ctx.tx.seatingRule.findFirst({
      where: { id, eventId: ctx.plan.eventId },
      include: { members: true },
    });
    if (!rule) throw new AppError('not_found');
    if (rule.revision !== revision || rule.deletedAt) {
      throw new AppError('stale_version', 'The rule was changed', { rule: toRuleDto(rule) });
    }
  }

  private record(ctx: PlanTx, user: User, action: string, count: number) {
    return this.activity.record(
      {
        weddingId: ctx.plan.weddingId,
        actor: { type: 'user', userId: user.id, label: user.name },
        action,
        entityType: 'floor_plan',
        entityId: ctx.plan.id,
        meta: { count },
      },
      ctx.tx,
    );
  }
}

import { Inject, Injectable } from '@nestjs/common';
import {
  MAX_HALL_TEMPLATES,
  type applyHallSchema,
  type ApplyHallDto,
  type createHallSchema,
  type hallFromPlanSchema,
  type HallDto,
  type HallElement,
  type HallSummaryDto,
  type updateHallSchema,
} from '@wp/core/contracts/halls';
import { AppError } from '@wp/core/errors';
import { isTableType, readHallParts, type HallPart } from '@wp/core/floor';
import type { Db, HallTemplate, Prisma, User } from '@wp/db';
import type { z } from 'zod';
import type { StudioContext } from '../../access/types.js';
import { WeddingAccessService } from '../../access/wedding-access.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import { PlanStore } from '../floor/plan-store.js';
import { VersionsService } from '../floor/versions.service.js';
import { writeSeats } from '../seating/assignments.js';
import {
  elementRows,
  elementsOf,
  findHall,
  fromFloorElement,
  storedElements,
  toHallSummary,
} from './template.js';

const toDto = (template: HallTemplate): HallDto => ({
  ...toHallSummary(template),
  elements: elementsOf(template),
});

/** Holds the template until the transaction ends, so of two changes to one revision one wins. */
async function lockHall(
  tx: Prisma.TransactionClient,
  studioId: string,
  hallId: string,
  revision: number,
): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "HallTemplate" WHERE "id" = ${hallId} FOR UPDATE`;
  const hall = await findHall(tx, studioId, hallId);
  if (hall.revision !== revision) {
    throw new AppError('stale_version', 'The hall has changed', { hall: toDto(hall) });
  }
}

@Injectable()
export class HallsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly plans: Plans,
    private readonly store: PlanStore,
    private readonly weddings: WeddingAccessService,
    private readonly versions: VersionsService,
    private readonly activity: ActivityLog,
  ) {}

  async list(
    studioId: string,
    { elements: withElements, limit }: { elements?: boolean; limit?: number } = {},
  ): Promise<{ halls: (HallSummaryDto | HallDto)[] }> {
    const templates = await this.db.hallTemplate.findMany({
      where: { studioId, deletedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return { halls: templates.map(withElements ? toDto : toHallSummary) };
  }

  async get(studioId: string, hallId: string): Promise<HallDto> {
    return toDto(await findHall(this.db, studioId, hallId));
  }

  create(
    studio: StudioContext,
    user: User,
    input: z.output<typeof createHallSchema>,
  ): Promise<HallDto> {
    const { elements, ...fields } = input;
    return this.insert(studio.studioId, user, { ...fields, elements });
  }

  async createFromPlan(
    studio: StudioContext,
    user: User,
    { name, weddingId, eventId }: z.output<typeof hallFromPlanSchema>,
  ): Promise<HallDto> {
    await this.weddings.forStudio(studio.studioId, weddingId, user.id, 'seating', 'read');
    const plan = await this.store.find(weddingId, eventId);
    const elements = await this.db.floorElement.findMany({
      where: { planId: plan.id, deletedAt: null },
      orderBy: [{ zIndex: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const { widthCm, heightCm, gridCm } = plan;
    return this.insert(studio.studioId, user, {
      name,
      widthCm,
      heightCm,
      gridCm,
      parts: readHallParts(plan.parts),
      elements: elements.map(fromFloorElement),
    });
  }

  private async insert(
    studioId: string,
    user: User,
    data: {
      name: string;
      widthCm: number;
      heightCm: number;
      gridCm: number;
      parts: HallPart[];
      elements: HallElement[];
    },
  ): Promise<HallDto> {
    await this.plans.assertStudioFeature(studioId, 'hallTemplates');
    const template = await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "Studio" WHERE "id" = ${studioId} FOR UPDATE`;
      const count = await tx.hallTemplate.count({ where: { studioId, deletedAt: null } });
      this.plans.assertWithinLimit(MAX_HALL_TEMPLATES, count, 'halls');
      const created = await tx.hallTemplate.create({
        data: { ...data, studioId, elements: storedElements(data.elements) },
      });
      await this.record(tx, studioId, user, 'hall.created', created.id);
      return created;
    });
    return toDto(template);
  }

  async update(
    studio: StudioContext,
    user: User,
    hallId: string,
    revision: number,
    input: z.output<typeof updateHallSchema>,
  ): Promise<HallDto> {
    const { studioId } = studio;
    await this.plans.assertStudioFeature(studioId, 'hallTemplates');
    const { elements, ...fields } = input;
    const updated = await this.db.$transaction(async (tx) => {
      await lockHall(tx, studioId, hallId, revision);
      const row = await tx.hallTemplate.update({
        where: { id: hallId },
        data: {
          ...fields,
          elements: elements && storedElements(elements),
          revision: { increment: 1 },
        },
      });
      await this.record(tx, studioId, user, 'hall.updated', hallId);
      return row;
    });
    return toDto(updated);
  }

  /** Allowed on any plan: after a downgrade old templates can still be cleared out. */
  async remove(studio: StudioContext, user: User, hallId: string, revision: number): Promise<void> {
    await this.db.$transaction(async (tx) => {
      await lockHall(tx, studio.studioId, hallId, revision);
      await tx.hallTemplate.update({ where: { id: hallId }, data: { deletedAt: new Date() } });
      await this.record(tx, studio.studioId, user, 'hall.deleted', hallId);
    });
  }

  /**
   * Replaces the hall of an event. Guests seated there are not lost: they go to the "lost their
   * seat" list, which is why a plan with anything on it needs `confirm`.
   */
  async apply(
    studio: StudioContext,
    user: User,
    hallId: string,
    { weddingId, eventId }: z.output<typeof applyHallSchema>,
    confirm: boolean,
  ): Promise<ApplyHallDto> {
    const { studioId } = studio;
    await this.weddings.forStudio(studioId, weddingId, user.id, 'seating', 'write');
    await this.plans.assertStudioFeature(studioId, 'hallTemplates');
    const template = await findHall(this.db, studioId, hallId);
    const elements = elementsOf(template);
    const { widthCm, heightCm, gridCm } = template;
    const parts = readHallParts(template.parts);
    const wedding = await this.plans.forWedding(weddingId);
    const maxTables = wedding.limits.maxTables;
    await this.store.assertEvent(weddingId, eventId);
    await this.db.floorPlan.createMany({
      data: [{ weddingId, eventId, widthCm, heightCm, gridCm, parts }],
      skipDuplicates: true,
    });

    return this.store.write(
      weddingId,
      eventId,
      async (ctx) => {
        const old = await ctx.tx.floorElement.findMany({
          where: { planId: ctx.plan.id, deletedAt: null },
          select: { id: true, tableLabel: true },
        });
        const labels = new Map(old.map((e) => [e.id, e.tableLabel]));
        const seated = await ctx.tx.seatAssignment.findMany({
          where: { eventId, elementId: { in: [...labels.keys()] } },
        });
        if (old.length > 0 && !confirm) {
          throw new AppError('confirmation_required', 'The hall of this event will be replaced', {
            elements: old.length,
            seats: seated.length,
          });
        }
        await this.store.assertTableRoom(
          ctx,
          weddingId,
          maxTables,
          elements.filter((e) => isTableType(e.type)).length,
          { excludePlanId: ctx.plan.id },
        );
        // Replacing a seated hall loses work; the saved version is the way back.
        if (seated.length > 0) await this.versions.snapshot(ctx, 'before_template', user.id);
        const revision = ctx.revision();
        await ctx.tx.floorElement.updateMany({
          where: { id: { in: [...labels.keys()] } },
          data: { deletedAt: new Date(), revision },
        });
        await writeSeats(
          ctx,
          seated.map((row) => ({
            guestId: row.guestId,
            seat: null,
            displacedFrom: {
              elementId: row.elementId!,
              seatIndex: row.seatIndex!,
              label: labels.get(row.elementId!) ?? null,
            },
          })),
        );
        await ctx.tx.floorPlan.update({
          where: { id: ctx.plan.id },
          data: { widthCm, heightCm, gridCm, parts, settingsRevision: revision },
        });
        await ctx.tx.floorElement.createMany({
          data: elementRows(elements, ctx.plan, revision),
        });
        await this.activity.record(
          {
            weddingId,
            studioId,
            actor: { type: 'user', userId: user.id, label: user.name },
            action: 'floor.template_applied',
            entityType: 'floor_plan',
            entityId: ctx.plan.id,
            meta: { hallId, displaced: seated.length },
          },
          ctx.tx,
        );
        return { planId: ctx.plan.id, revision, displaced: seated.length };
      },
      { lockWedding: maxTables !== null },
    );
  }

  private record(
    client: Db | Prisma.TransactionClient,
    studioId: string,
    user: User,
    action: string,
    entityId: string,
  ) {
    return this.activity.record(
      {
        studioId,
        actor: { type: 'user', userId: user.id, label: user.name },
        action,
        entityType: 'hall_template',
        entityId,
      },
      client,
    );
  }
}

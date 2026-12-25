/** Turning stored hall templates into floor rows and back. */
import type { HallElement, HallSummaryDto } from '@wp/core/contracts/halls';
import { AppError } from '@wp/core/errors';
import { isTableType, paramsOf, readHallParts, type ShapeParams } from '@wp/core/floor';
import type { DbClient, FloorElement, HallTemplate, Prisma } from '@wp/db';

export const elementsOf = (template: Pick<HallTemplate, 'elements'>) =>
  template.elements as unknown as HallElement[];

export const storedElements = (elements: readonly HallElement[]) =>
  elements as unknown as Prisma.InputJsonValue;

export function toHallSummary(template: HallTemplate): HallSummaryDto {
  const elements = elementsOf(template);
  return {
    id: template.id,
    name: template.name,
    widthCm: template.widthCm,
    heightCm: template.heightCm,
    gridCm: template.gridCm,
    parts: readHallParts(template.parts),
    tables: elements.filter((e) => isTableType(e.type)).length,
    seats: elements.reduce((sum, e) => sum + e.seatCount, 0),
    revision: template.revision,
    updatedAt: template.updatedAt.toISOString(),
  };
}

/** A floor element without its identity: what a template keeps of it. */
export const fromFloorElement = (row: FloorElement): HallElement => ({
  type: row.type,
  x: row.x,
  y: row.y,
  rotation: row.rotation,
  w: row.w,
  h: row.h,
  shapeParams: paramsOf({ type: row.type, shapeParams: row.shapeParams as ShapeParams }),
  seatCount: row.seatCount,
  tableLabel: row.tableLabel,
  text: row.text,
  locked: row.locked,
  zIndex: row.zIndex,
});

export const elementRows = (
  elements: readonly HallElement[],
  plan: { id: string; weddingId: string },
  revision: number,
): Prisma.FloorElementCreateManyInput[] =>
  elements.map(({ shapeParams, ...element }) => ({
    ...element,
    shapeParams: shapeParams as Record<string, number | boolean>,
    weddingId: plan.weddingId,
    planId: plan.id,
    revision,
  }));

/** Another studio's template, a deleted one and a missing one look the same. */
export async function findHall(
  db: DbClient,
  studioId: string,
  hallId: string,
): Promise<HallTemplate> {
  const template = await db.hallTemplate.findFirst({
    where: { id: hallId, studioId, deletedAt: null },
  });
  if (!template) throw new AppError('not_found');
  return template;
}

/** The plan of an event that has none yet, such as in a wedding being created. */
export async function createPlanFrom(
  tx: Prisma.TransactionClient,
  target: { weddingId: string; eventId: string },
  source: {
    widthCm: number;
    heightCm: number;
    gridCm: number;
    /** Stored JSON of a template or a plan. */
    parts: unknown;
    elements: readonly HallElement[];
  },
): Promise<void> {
  const { widthCm, heightCm, gridCm, elements } = source;
  const parts = readHallParts(source.parts);
  const plan = await tx.floorPlan.create({
    data: { ...target, widthCm, heightCm, gridCm, parts, revision: 1, settingsRevision: 1 },
  });
  await tx.floorElement.createMany({ data: elementRows(elements, plan, 1) });
}

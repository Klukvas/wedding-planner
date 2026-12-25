/** Request and response contracts of hall templates: floor elements without ids or seating. */
import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import { defaultSeats } from '../floor/seats.js';
import { hallPartsSchema, type HallPart } from '../floor/hall-shape.js';
import { DEFAULT_SIZE, type ElementType, type ShapeParams } from '../floor/shapes.js';
import { idSchema, nameSchema } from './common.js';
import { createElementSchema, elementShapeSchema } from './floor.js';

export const MAX_TEMPLATE_ELEMENTS = 500;
export const MAX_HALL_TEMPLATES = 100;

/** The element contract of the floor editor, with every omitted value filled in. */
export const hallElementSchema = createElementSchema.omit({ id: true }).transform((input, ctx) => {
  const { type } = input;
  const fallback = DEFAULT_SIZE[type];
  const round = type === 'round';
  const shape = {
    type,
    w: input.w ?? (round ? input.h : undefined) ?? fallback.w,
    h: input.h ?? (round ? input.w : undefined) ?? fallback.h,
    shapeParams: input.shapeParams,
  };
  const parse = (seatCount: number) => elementShapeSchema.safeParse({ ...shape, seatCount });
  let checked = parse(0);
  if (checked.success) checked = parse(input.seatCount ?? defaultSeats(checked.data));
  if (!checked.success) {
    for (const issue of checked.error.issues) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
    return z.NEVER;
  }
  const table = checked.data.seatCount > 0 || input.tableLabel !== undefined;
  return {
    ...checked.data,
    x: input.x,
    y: input.y,
    rotation: input.rotation ?? 0,
    tableLabel: table ? (input.tableLabel ?? null) : null,
    text: input.text ?? null,
    locked: input.locked ?? false,
    zIndex: input.zIndex ?? 0,
  };
});

export interface HallElement {
  type: ElementType;
  x: number;
  y: number;
  rotation: number;
  w: number;
  h: number;
  shapeParams: ShapeParams;
  seatCount: number;
  tableLabel: string | null;
  text: string | null;
  locked: boolean;
  zIndex: number;
}

const side = z.number().int().min(300).max(20_000);
const grid = z.number().int().min(LIMITS.floorGridMinCm).max(LIMITS.floorGridMaxCm);
const elements = z.array(hallElementSchema).max(MAX_TEMPLATE_ELEMENTS);

export const createHallSchema = z.strictObject({
  name: nameSchema,
  widthCm: side.default(2000),
  heightCm: side.default(1500),
  gridCm: grid.default(20),
  parts: hallPartsSchema.default([]),
  elements: elements.default([]),
});
export type CreateHallInput = z.input<typeof createHallSchema>;

export const updateHallSchema = z
  .strictObject({
    name: nameSchema,
    widthCm: side,
    heightCm: side,
    gridCm: grid,
    parts: hallPartsSchema,
    elements,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'empty_update' });
export type UpdateHallInput = z.input<typeof updateHallSchema>;

export const hallFromPlanSchema = z.strictObject({
  name: nameSchema,
  weddingId: idSchema,
  eventId: idSchema,
});

export const applyHallSchema = z.strictObject({ weddingId: idSchema, eventId: idSchema });

export const hallParamsSchema = z.object({ studioId: idSchema, hallId: idSchema });

/** `elements=true` adds every shape, so a list with thumbnails takes one request. */
export const hallListQuerySchema = z.object({
  elements: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
  limit: z.coerce.number().int().min(1).max(MAX_HALL_TEMPLATES).optional(),
});

export interface HallSummaryDto {
  id: string;
  name: string;
  widthCm: number;
  heightCm: number;
  gridCm: number;
  parts: HallPart[];
  tables: number;
  seats: number;
  /** Sent back as If-Match with a change or a deletion. */
  revision: number;
  updatedAt: string;
}

export interface HallDto extends HallSummaryDto {
  elements: HallElement[];
}

export interface ApplyHallDto {
  planId: string;
  /** The editor must reload the plan: the whole hall changed. */
  revision: number;
  /** Guests moved to the "lost their seat" list. */
  displaced: number;
}

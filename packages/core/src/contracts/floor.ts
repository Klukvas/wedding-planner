/** Request and response contracts of the floor area. */
import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import { hallPartsSchema, type HallPart } from '../floor/hall-shape.js';
import { maxSeats } from '../floor/seats.js';
import {
  ELEMENT_TYPES,
  MAX_ELEMENT_CM,
  MAX_ELEMENT_TEXT,
  MAX_SEATS_PER_ELEMENT,
  MAX_TABLE_LABEL,
  minSize,
  parseShapeParams,
  type ElementType,
  type ShapeParams,
} from '../floor/shapes.js';
import type { RsvpState, RuleDto, SeatAssignmentDto } from './seating.js';
import { idSchema, textSchema, versionSchema } from './common.js';

export const elementTypeSchema = z.enum(ELEMENT_TYPES);

const coordinate = z.number().min(-10_000).max(30_000);
const rotation = z
  .number()
  .min(-3600)
  .max(3600)
  .transform((value) => ((value % 360) + 360) % 360);
const size = z.number().positive().max(MAX_ELEMENT_CM);
const seatCount = z.number().int().min(0).max(MAX_SEATS_PER_ELEMENT);
const tableLabel = textSchema(MAX_TABLE_LABEL, 1).nullable();
const caption = textSchema(MAX_ELEMENT_TEXT).nullable();
const zIndex = z.number().int().min(0).max(100_000);
/** Checked against the element type by `elementShapeSchema`. */
const shapeParams = z.record(z.string().max(16), z.union([z.number(), z.boolean()]));
const hallSide = z.number().int().min(300).max(20_000);
const grid = z.number().int().min(LIMITS.floorGridMinCm).max(LIMITS.floorGridMaxCm);

/** The complete shape contract of one element: parameters, minimum size and seat count. */
export const elementShapeSchema = z
  .object({
    type: elementTypeSchema,
    w: size,
    h: size,
    shapeParams: shapeParams.optional(),
    seatCount,
  })
  .transform((shape, ctx) => {
    const fail = (path: string, message: string) => {
      ctx.addIssue({ code: 'custom', path: [path], message });
      return z.NEVER;
    };
    let params: ShapeParams;
    try {
      params = parseShapeParams(shape.type, shape.shapeParams);
    } catch {
      return fail('shapeParams', 'invalid_shape_params');
    }
    const min = minSize(shape.type, params);
    if (shape.w < min.w) return fail('w', 'too_small');
    if (shape.h < min.h) return fail('h', 'too_small');
    if (shape.type === 'round' && shape.w !== shape.h) return fail('h', 'not_round');
    const result = { ...shape, shapeParams: params };
    if (shape.seatCount > maxSeats(result)) return fail('seatCount', 'too_many_seats');
    return result;
  });

/** Omitted size, seat count and table number get the defaults of the type. */
export const createElementSchema = z.strictObject({
  /** Chosen by the client, so that a retried request does not create a second element. */
  id: idSchema.optional(),
  type: elementTypeSchema,
  x: coordinate,
  y: coordinate,
  rotation: rotation.optional(),
  w: size.optional(),
  h: size.optional(),
  shapeParams: shapeParams.optional(),
  seatCount: seatCount.optional(),
  tableLabel: tableLabel.optional(),
  text: caption.optional(),
  locked: z.boolean().optional(),
  zIndex: zIndex.optional(),
});

export const duplicateElementSchema = z.strictObject({ id: idSchema.optional() }).default({});

export const patchElementSchema = z
  .strictObject({
    /** Changing the type of a table keeps its number and as many guests as fit. */
    type: elementTypeSchema,
    x: coordinate,
    y: coordinate,
    rotation,
    w: size,
    h: size,
    shapeParams,
    seatCount,
    tableLabel,
    text: caption,
    locked: z.boolean(),
    zIndex,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'empty_patch' });

export const bulkMoveSchema = z.strictObject({
  moves: z
    .array(
      z.strictObject({
        id: idSchema,
        revision: versionSchema,
        x: coordinate,
        y: coordinate,
        rotation: rotation.optional(),
      }),
    )
    .min(1)
    .max(500)
    .refine((moves) => new Set(moves.map((m) => m.id)).size === moves.length, 'duplicate_element'),
});

export const createPlanSchema = z.strictObject({
  widthCm: hallSide.default(2000),
  heightCm: hallSide.default(1500),
  gridCm: grid.default(20),
});

export const patchPlanSchema = z
  .strictObject({ widthCm: hallSide, heightCm: hallSide, gridCm: grid, parts: hallPartsSchema })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'empty_patch' });

export const floorParamsSchema = z.object({ weddingId: idSchema, eventId: idSchema });
export const elementParamsSchema = floorParamsSchema.extend({ elementId: idSchema });
export const versionParamsSchema = floorParamsSchema.extend({ versionId: idSchema });
export const changesQuerySchema = z.strictObject({
  since: z.coerce.number().int().nonnegative(),
});
export const saveVersionSchema = z.strictObject({
  name: textSchema(80, 1).optional(),
});

export interface PlanDto {
  id: string;
  eventId: string;
  widthCm: number;
  heightCm: number;
  gridCm: number;
  /** Stored as entered; normalized by `hallShape` when drawn. */
  parts: HallPart[];
  revision: number;
  /** If-Match value of width, height, grid and shape. */
  settingsRevision: number;
}

export interface ElementDto {
  id: string;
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
  /** If-Match value of this element. */
  revision: number;
  deleted: boolean;
}

export interface SeatingGuestDto {
  id: string;
  householdId: string;
  firstName: string;
  lastName: string;
  ageGroup: 'adult' | 'infant' | 'child' | 'teen';
  side: 'partner1' | 'partner2' | 'both' | null;
  groupName: string | null;
  isPlusOne: boolean;
  rsvp: RsvpState;
}

export interface SeatingLimitsDto {
  /** null is unlimited; counted over all plans of the wedding. */
  maxTables: number | null;
  tables: number;
  /** Tables over the plan limit: they can be emptied or removed but not edited or filled. */
  readOnlyElementIds: string[];
  seatingRules: boolean;
  autoseat: boolean;
}

export interface FloorPayloadDto {
  plan: PlanDto;
  elements: ElementDto[];
  /** Everyone invited to the event. */
  guests: SeatingGuestDto[];
  households: { id: string; name: string }[];
  /** Seated guests and those who lost their seat. */
  assignments: SeatAssignmentDto[];
  rules: RuleDto[];
  limits: SeatingLimitsDto;
  canWrite: boolean;
}

export interface FloorChangesDto {
  revision: number;
  plan: PlanDto;
  elements: ElementDto[];
  /** An entry with neither seat nor `displacedFrom` means "unseated". */
  assignments: SeatAssignmentDto[];
  rules: RuleDto[];
  /** Current set of seated guests who declined; answers do not move the plan revision. */
  declinedSeated: string[];
}

/**
 * Every mutation says which plan revision it built on. A client may move its poll cursor to
 * `revision` only when `previousRevision` equals the cursor, else it would skip changes.
 */
export interface RevisionDto {
  revision: number;
  previousRevision: number;
}

export interface ElementResultDto extends RevisionDto {
  element: ElementDto;
  /** Seats changed by this operation: guests who lost theirs or got it back. */
  assignments: SeatAssignmentDto[];
}

export interface BulkMoveResultDto extends RevisionDto {
  elements: ElementDto[];
}

export interface PlanResultDto {
  previousRevision: number;
  plan: PlanDto;
  /** Elements crossing the walls; they are highlighted, never removed. */
  outOfHall: string[];
}

export interface VersionDto {
  id: string;
  name: string | null;
  reason: 'manual' | 'export' | 'before_restore' | 'before_template';
  revision: number;
  createdAt: string;
}

export interface VersionPreviewDto extends VersionDto {
  widthCm: number;
  heightCm: number;
  gridCm: number;
  parts: HallPart[];
  elements: ElementDto[];
  assignments: SeatAssignmentDto[];
  rules: RuleDto[];
  /** Guests of the version who are gone or no longer invited; restoring skips them. */
  missingGuestIds: string[];
}

export interface RestoreResultDto extends RevisionDto {
  /** Saved just before restoring. */
  backupVersionId: string;
  skippedGuestIds: string[];
}

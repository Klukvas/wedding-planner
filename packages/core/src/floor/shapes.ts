import { z } from 'zod';

/**
 * Shape contract of hall elements. All lengths are plan centimetres; x/y of an element are its
 * centre, rotation is clockwise degrees, y grows downwards.
 */
export const TABLE_TYPES = ['round', 'rect', 'banquet', 't', 'u'] as const;
export const FIXTURE_TYPES = ['stage', 'dance_floor', 'bar', 'column', 'label'] as const;
export const ELEMENT_TYPES = [...TABLE_TYPES, ...FIXTURE_TYPES] as const;
export type TableType = (typeof TABLE_TYPES)[number];
export type ElementType = (typeof ELEMENT_TYPES)[number];

export const isTableType = (type: ElementType): type is TableType =>
  (TABLE_TYPES as readonly string[]).includes(type);

/** Comfortable space per person along an edge; defines default seat counts. */
export const SEAT_PITCH_CM = 60;
/** The tightest spacing still accepted; defines the largest seat count. */
export const MIN_SEAT_PITCH_CM = 45;
export const CHAIR_SIZE_CM = 40;
/** Distance from the table edge to the centre of a chair. */
export const CHAIR_OFFSET_CM = 28;
export const MAX_ELEMENT_CM = 5000;
export const MAX_BANQUET_MODULES = 12;
export const MAX_SEATS_PER_ELEMENT = 200;
export const MAX_TABLE_LABEL = 8;
export const MAX_ELEMENT_TEXT = 80;

export interface ShapeParams {
  /** Seats on the short ends (rect, banquet, t, u). */
  ends?: boolean;
  /** Joined modules of a banquet table. */
  modules?: number;
  /** Width of the arms of a T or U table. */
  depth?: number;
  /** Seats on the inner side of a U table as well. */
  inner?: boolean;
}

export interface ElementShape {
  type: ElementType;
  w: number;
  h: number;
  shapeParams?: ShapeParams;
  seatCount: number;
}

export interface PlacedElement extends ElementShape {
  x: number;
  y: number;
  rotation: number;
}

export const DEFAULT_PARAMS: Record<ElementType, ShapeParams> = {
  round: {},
  rect: { ends: false },
  banquet: { modules: 2, ends: false },
  t: { depth: 100, ends: false },
  u: { depth: 100, ends: false, inner: false },
  stage: {},
  dance_floor: {},
  bar: {},
  column: {},
  label: {},
};

export const DEFAULT_SIZE: Record<ElementType, { w: number; h: number }> = {
  round: { w: 180, h: 180 },
  rect: { w: 200, h: 100 },
  banquet: { w: 500, h: 100 },
  t: { w: 400, h: 300 },
  u: { w: 500, h: 360 },
  stage: { w: 600, h: 200 },
  dance_floor: { w: 500, h: 400 },
  bar: { w: 300, h: 80 },
  column: { w: 50, h: 50 },
  label: { w: 200, h: 60 },
};

const EMPTY = z.strictObject({});
const ends = z.boolean().default(false);
const depth = z.number().min(60).max(400).default(100);

const PARAM_SCHEMAS = {
  round: EMPTY,
  rect: z.strictObject({ ends }),
  banquet: z.strictObject({
    modules: z.number().int().min(1).max(MAX_BANQUET_MODULES).default(2),
    ends,
  }),
  t: z.strictObject({ depth, ends }),
  u: z.strictObject({ depth, ends, inner: z.boolean().default(false) }),
  stage: EMPTY,
  dance_floor: EMPTY,
  bar: EMPTY,
  column: EMPTY,
  label: EMPTY,
} as const satisfies Record<ElementType, z.ZodType>;

/** Smallest accepted footprint; T and U also depend on the arm depth. */
export function minSize(type: ElementType, params: ShapeParams = {}): { w: number; h: number } {
  const arm = params.depth ?? DEFAULT_PARAMS[type].depth ?? 0;
  switch (type) {
    case 'round':
      return { w: 80, h: 80 };
    case 'rect':
      return { w: 80, h: 60 };
    case 'banquet':
      return { w: 80 * (params.modules ?? DEFAULT_PARAMS.banquet.modules!), h: 60 };
    case 't':
      return { w: arm + 120, h: arm + 60 };
    case 'u':
      return { w: 2 * arm + 100, h: arm + 60 };
    case 'stage':
      return { w: 100, h: 60 };
    case 'dance_floor':
      return { w: 100, h: 100 };
    case 'bar':
      return { w: 60, h: 40 };
    case 'column':
      return { w: 20, h: 20 };
    case 'label':
      return { w: 40, h: 20 };
  }
}

/** Parses stored or submitted shape parameters into their complete form; throws on unknown keys. */
export function parseShapeParams(type: ElementType, value: unknown): ShapeParams {
  return PARAM_SCHEMAS[type].parse(value ?? {}) as ShapeParams;
}

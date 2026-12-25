/** The walls of a hall for drawing: its outline, built once per shape and size. */
import { hallShape, type HallPart, type HallShape, type HallSize } from '@wp/core/floor';

const NO_PARTS: readonly HallPart[] = [];
const shapes = new WeakMap<
  readonly HallPart[],
  { widthCm: number; heightCm: number; shape: HallShape }
>();

/**
 * The normalized shape of the hall. Plans of one shape share their parts list, so it is built
 * once per shape and size, never per frame.
 */
export function hallShapeOf(hall: HallSize): HallShape {
  const parts = hall.parts ?? NO_PARTS;
  const cached = shapes.get(parts);
  if (cached && cached.widthCm === hall.widthCm && cached.heightCm === hall.heightCm) {
    return cached.shape;
  }
  const shape = hallShape({ widthCm: hall.widthCm, heightCm: hall.heightCm, parts });
  shapes.set(parts, { widthCm: hall.widthCm, heightCm: hall.heightCm, shape });
  return shape;
}

/** The walls of the hall as SVG path data. */
export const hallPath = (hall: HallSize): string =>
  `M ${hallShapeOf(hall)
    .outline.map((p) => `${p.x} ${p.y}`)
    .join(' L ')} Z`;

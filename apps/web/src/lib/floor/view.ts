/** Screen = plan centimetres × scale + offset. */
import type { Box, Point } from '@wp/core/floor';

export interface View {
  scale: number;
  x: number;
  y: number;
}

/** Pixels per centimetre that the interface calls 100 %. */
export const REFERENCE_SCALE = 0.6;
export const MIN_SCALE = 0.08;
export const MAX_SCALE = 3.6;
/** Names are not drawn below half size: they would be unreadable. */
export const NAMES_FROM = REFERENCE_SCALE * 0.5;

export const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

export const toPlanPoint = (view: View, point: Point): Point => ({
  x: (point.x - view.x) / view.scale,
  y: (point.y - view.y) / view.scale,
});

export const toScreenPoint = (view: View, point: Point): Point => ({
  x: point.x * view.scale + view.x,
  y: point.y * view.scale + view.y,
});

/** Zoom keeping the plan point under `at` where it is. */
export function zoomAt(view: View, at: Point, scale: number): View {
  const next = clampScale(scale);
  const plan = toPlanPoint(view, at);
  return { scale: next, x: at.x - plan.x * next, y: at.y - plan.y * next };
}

export function fitBox(
  box: Box,
  size: { width: number; height: number },
  padding = 24,
  maxScale = 1.4,
): View {
  const width = Math.max(1, box.maxX - box.minX);
  const height = Math.max(1, box.maxY - box.minY);
  const scale = clampScale(
    Math.min(maxScale, (size.width - padding * 2) / width, (size.height - padding * 2) / height),
  );
  return {
    scale,
    x: (size.width - width * scale) / 2 - box.minX * scale,
    y: (size.height - height * scale) / 2 - box.minY * scale,
  };
}

/** Font size of names in centimetres for a zoom, null when they are hidden. */
export function nameFont(scale: number): number | null {
  if (scale < NAMES_FROM) return null;
  const wanted = 10 / scale;
  return wanted >= 14 ? 15 : wanted >= 12 ? 13 : wanted >= 10 ? 11 : 9;
}

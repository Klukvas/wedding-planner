export interface Point {
  x: number;
  y: number;
}

/** Axis-aligned box in plan centimetres. */
export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const round2 = (value: number): number => Math.round(value * 100) / 100 || 0;

export const normalizeAngle = (degrees: number): number => ((degrees % 360) + 360) % 360;

/** Clockwise on screen (y down), the same direction as SVG and Konva rotation. */
export function rotatePoint(point: Point, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

export function boxOfPoints(points: readonly Point[]): Box {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of points) {
    box.minX = Math.min(box.minX, p.x);
    box.minY = Math.min(box.minY, p.y);
    box.maxX = Math.max(box.maxX, p.x);
    box.maxY = Math.max(box.maxY, p.y);
  }
  return box;
}

export const unionBox = (a: Box, b: Box): Box => ({
  minX: Math.min(a.minX, b.minX),
  minY: Math.min(a.minY, b.minY),
  maxX: Math.max(a.maxX, b.maxX),
  maxY: Math.max(a.maxY, b.maxY),
});

export const boxesOverlap = (a: Box, b: Box, margin = 0): boolean =>
  a.minX < b.maxX + margin &&
  b.minX < a.maxX + margin &&
  a.minY < b.maxY + margin &&
  b.minY < a.maxY + margin;

/** Separating axis test for two convex polygons; touching edges do not count. */
export function polygonsOverlap(a: readonly Point[], b: readonly Point[]): boolean {
  for (const polygon of [a, b]) {
    for (let i = 0; i < polygon.length; i += 1) {
      const p = polygon[i]!;
      const q = polygon[(i + 1) % polygon.length]!;
      const axis = { x: q.y - p.y, y: p.x - q.x };
      const project = (points: readonly Point[]) => points.map((v) => v.x * axis.x + v.y * axis.y);
      const pa = project(a);
      const pb = project(b);
      if (Math.max(...pa) <= Math.min(...pb) + 1e-6 || Math.max(...pb) <= Math.min(...pa) + 1e-6) {
        return false;
      }
    }
  }
  return true;
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t =
    length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

export function circleOverlapsPolygon(
  centre: Point,
  radius: number,
  polygon: readonly Point[],
): boolean {
  let inside = true;
  let sign = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    if (distanceToSegment(centre, a, b) < radius - 1e-6) return true;
    const cross = Math.sign((b.x - a.x) * (centre.y - a.y) - (b.y - a.y) * (centre.x - a.x));
    if (cross !== 0) {
      if (sign === 0) sign = cross;
      else if (sign !== cross) inside = false;
    }
  }
  return inside;
}

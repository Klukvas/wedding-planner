// Procedural olive branch in the manner of an engraving. Deterministic: the same seed gives the
// same drawing, so server and client markup agree. Ported from design/directions/src/lib.
type Point = readonly [number, number];
type Curve = readonly [Point, Point, Point, Point];

const random = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const round = (n: number) => Math.round(n * 10) / 10;
const xy = (p: Point) => `${round(p[0])} ${round(p[1])}`;
const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
const scaled = (a: Point, s: number): Point => [a[0] * s, a[1] * s];
const polar = (degrees: number, radius = 1): Point => [
  Math.cos((degrees * Math.PI) / 180) * radius,
  Math.sin((degrees * Math.PI) / 180) * radius,
];
const curvePath = (c: Curve) => `M${xy(c[0])}C${xy(c[1])} ${xy(c[2])} ${xy(c[3])}`;

function pointAt(c: Curve, t: number): Point {
  const u = 1 - t;
  const axis = (i: 0 | 1) =>
    u * u * u * c[0][i] + 3 * u * u * t * c[1][i] + 3 * u * t * t * c[2][i] + t * t * t * c[3][i];
  return [axis(0), axis(1)];
}

function angleAt(c: Curve, t: number): number {
  const u = 1 - t;
  const axis = (i: 0 | 1) =>
    3 * u * u * (c[1][i] - c[0][i]) +
    6 * u * t * (c[2][i] - c[1][i]) +
    3 * t * t * (c[3][i] - c[2][i]);
  return (Math.atan2(axis(1), axis(0)) * 180) / Math.PI;
}

/** A stem as a tapering pair of lines. */
function stem(c: Curve, from: number, to: number): string {
  const side = (sign: number) => {
    const offset = c.map((p, i) => {
      const t = i / 3;
      const normal = polar(
        angleAt(c, Math.min(0.98, Math.max(0.02, t))) + 90 * sign,
        (from + (to - from) * t) / 2,
      );
      return add(p, normal);
    }) as unknown as Curve;
    return `<path d="${curvePath(offset)}"/>`;
  };
  return side(1) + side(-1);
}

/** Lanceolate leaf with a midrib and hatching on the shaded half. */
function leaf(
  base: Point,
  degrees: number,
  length: number,
  width: number,
  bend: number,
  hatched: boolean,
): string {
  const along = polar(degrees);
  const across = polar(degrees + 90);
  const at = (t: number, o: number) =>
    add(add(base, scaled(along, length * t)), scaled(across, o + bend * length * t * t));
  const tip = at(1, 0);
  const petiole = at(0.1, 0);
  const upper: Curve = [petiole, at(0.3, width * 0.62), at(0.7, width * 0.56), tip];
  const lower: Curve = [petiole, at(0.3, -width * 0.62), at(0.7, -width * 0.5), tip];
  const rib: Curve = [petiole, at(0.35, width * 0.03), at(0.62, width * 0.02), at(0.9, 0)];
  let out = `<path d="M${xy(base)}L${xy(petiole)}"/><path d="${curvePath(upper)}"/>`;
  out += `<path d="${curvePath(lower)}"/><path class="hair" d="${curvePath(rib)}"/>`;
  if (hatched) {
    const count = Math.max(5, Math.round(length / 5));
    for (let i = 1; i < count; i++) {
      const t = i / count;
      const a = pointAt(rib, t * 0.9);
      const b = pointAt(lower, Math.min(0.97, t + 0.11));
      const end: Point = [a[0] + (b[0] - a[0]) * 0.82, a[1] + (b[1] - a[1]) * 0.82];
      const middle = add([(a[0] + end[0]) / 2, (a[1] + end[1]) / 2], scaled(along, length * 0.025));
      out += `<path class="hair" d="M${xy(a)}Q${xy(middle)} ${xy(end)}"/>`;
    }
  }
  return out;
}

function fruit(at: Point, degrees: number, radius: number): string {
  const center = add(at, polar(degrees, radius * 2.1));
  const [x, y] = center;
  const ry = radius * 0.7;
  let out = `<path d="M${xy(at)}Q${xy(add(at, polar(degrees - 18, radius)))} ${xy(add(center, polar(degrees + 180, radius)))}"/>`;
  out += `<g transform="rotate(${round(degrees)} ${xy(center)})">`;
  out += `<ellipse cx="${round(x)}" cy="${round(y)}" rx="${round(radius)}" ry="${round(ry)}"/>`;
  for (let i = 0; i < 4; i++) {
    const k = 0.34 + i * 0.17;
    out += `<path class="hair" d="M${round(x - radius * 0.7 + i * 1.4)} ${round(y + ry * k)}Q${round(x)} ${round(y + ry * (k + 0.34))} ${round(x + radius * (0.8 - i * 0.12))} ${round(y + ry * k * 0.6)}"/>`;
  }
  return out + '</g>';
}

export interface BranchShape {
  width: number;
  height: number;
  seed?: number;
  leaves?: number;
  fruits?: number;
  scale?: number;
}

/** The inner markup of an SVG with viewBox `0 0 width height`. */
export function oliveBranch(shape: BranchShape): string {
  const { width: w, height: h, seed = 7, leaves = 17, fruits = 5, scale = 1 } = shape;
  const next = random(seed);
  const main: Curve = [
    [w * 0.04, h * 0.66],
    [w * 0.3, h * 0.36],
    [w * 0.62, h * 0.72],
    [w * 0.95, h * 0.42],
  ];
  let out = stem(main, 3.2 * scale, 0.8 * scale);
  const size = Math.min(w, 700) * 0.15 * scale;
  for (let i = 0; i < leaves; i++) {
    const t = 0.07 + (i / leaves) * 0.9;
    const side = i % 2 ? 1 : -1;
    const length =
      size * (0.72 + 0.38 * Math.sin(Math.PI * Math.min(1, t * 1.05))) * (0.86 + next() * 0.26);
    out += leaf(
      pointAt(main, t),
      angleAt(main, t) + side * (30 + next() * 22),
      length,
      length * (0.2 + next() * 0.05),
      -side * (0.05 + next() * 0.1),
      next() > 0.3,
    );
  }
  out += leaf(main[3], angleAt(main, 1) - 4, size * 0.66, size * 0.14, 0.05, true);
  for (let i = 0; i < fruits; i++) {
    const t = 0.2 + (i / fruits) * 0.62 + next() * 0.05;
    const side = i % 2 ? -1 : 1;
    out += fruit(
      pointAt(main, t),
      angleAt(main, t) + side * (62 + next() * 35),
      size * 0.11 * (0.9 + next() * 0.25),
    );
  }
  return out;
}

// Citrus branch hanging from a woody stem: broad veined leaves and stippled fruit.
// Deterministic (same seed, same drawing). Ported from design/directions/src/lib; strokes of one
// weight are joined into a single path to keep the server-rendered markup small.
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

interface Ink {
  line: string[];
  hair: string[];
  fruit: string[];
  dots: string[];
  shine: string[];
}

function leaf(ink: Ink, base: Point, degrees: number, length: number, width: number): void {
  const along = polar(degrees);
  const across = polar(degrees + 90);
  const at = (t: number, o: number) => add(add(base, scaled(along, length * t)), scaled(across, o));
  const tip = at(1.12, length * 0.07);
  const petiole = at(0.12, 0);
  const upper: Curve = [petiole, at(0.24, width * 0.74), at(0.72, width * 0.62), tip];
  const lower: Curve = [petiole, at(0.24, -width * 0.72), at(0.7, -width * 0.5), tip];
  const rib: Curve = [
    petiole,
    at(0.4, width * 0.04),
    at(0.7, -width * 0.02),
    at(0.93, length * 0.03),
  ];
  ink.line.push(`M${xy(base)}L${xy(petiole)}`, curvePath(upper), curvePath(lower), curvePath(rib));
  for (let i = 1; i <= 6; i += 1) {
    const t = i / 7.6;
    const a = pointAt(rib, t);
    for (const [side, edge] of [
      [1, upper],
      [-1, lower],
    ] as const) {
      const b = pointAt(edge, Math.min(0.95, t + 0.2));
      const end: Point = [a[0] + (b[0] - a[0]) * 0.84, a[1] + (b[1] - a[1]) * 0.84];
      const middle = add(
        [(a[0] + end[0]) / 2, (a[1] + end[1]) / 2],
        scaled(across, -side * width * 0.07),
      );
      ink.hair.push(`M${xy(a)}Q${xy(middle)} ${xy(end)}`);
    }
  }
}

function fruit(ink: Ink, center: Point, degrees: number, rx: number, seed: number): void {
  const next = random(seed);
  const ry = rx * 0.76;
  const turn = polar(degrees);
  // x runs from the stem to the blossom end, y across.
  const at = (x: number, y: number): Point => [
    center[0] + x * rx * turn[0] - y * ry * turn[1],
    center[1] + x * rx * turn[1] + y * ry * turn[0],
  ];
  const c = (a: Point, b: Point, end: Point) => `C${xy(a)} ${xy(b)} ${xy(end)}`;
  const q = (a: Point, end: Point) => `Q${xy(a)} ${xy(end)}`;
  // A lemon: a full oval drawn out into a neck at the stem and a nipple at the other end.
  ink.fruit.push(
    `M${xy(at(-1.13, -0.08))}` +
      q(at(-1.02, -0.2), at(-0.92, -0.3)) +
      c(at(-0.74, -0.82), at(-0.38, -1), at(0, -1)) +
      c(at(0.46, -1), at(0.8, -0.7), at(0.96, -0.22)) +
      q(at(1.14, -0.2), at(1.2, 0)) +
      q(at(1.14, 0.2), at(0.96, 0.22)) +
      c(at(0.8, 0.7), at(0.46, 1), at(0, 1)) +
      c(at(-0.38, 1), at(-0.74, 0.82), at(-0.92, 0.3)) +
      q(at(-1.02, 0.2), at(-1.13, 0.08)) +
      'Z',
  );
  // Pores, denser towards the shaded side.
  for (let i = 0; i < 220; i += 1) {
    const angle = next() * Math.PI * 2;
    const reach = Math.sqrt(next()) * 0.88;
    const px = Math.cos(angle) * reach;
    const py = Math.sin(angle) * reach;
    if (next() > py * 0.9 + px * 0.2 + reach * reach * 0.35) continue;
    ink.dots.push(`M${xy(at(px, py))}h.1`);
  }
  // The light falling on the upper side.
  ink.shine.push(`M${xy(at(-0.55, -0.5))}${q(at(-0.1, -0.82), at(0.42, -0.62))}`);
}

export const CITRUS_VIEW = { width: 420, height: 300 };

export function citrusBranch(seed = 4): string {
  const { width: w, height: h } = CITRUS_VIEW;
  const ink: Ink = { line: [], hair: [], fruit: [], dots: [], shine: [] };
  const main: Curve = [
    [-6, h * 0.19],
    [w * 0.28, h * 0.35],
    [w * 0.56, h * 0.17],
    [w * 0.88, h * 0.4],
  ];
  for (const sign of [1, -1]) {
    const offset = main.map((p, i) => {
      const t = i / 3;
      const normal = angleAt(main, Math.min(0.98, Math.max(0.02, t))) + 90 * sign;
      return add(p, polar(normal, (6 - 4.4 * t) / 2));
    }) as unknown as Curve;
    ink.line.push(curvePath(offset));
  }
  const length = w * 0.25;
  for (const [t, turn, size] of [
    [0.14, 74, 1],
    [0.24, -52, 0.82],
    [0.4, 108, 0.96],
    [0.52, -46, 0.9],
    [0.68, 66, 1.04],
    [0.8, -58, 0.8],
    [0.97, 24, 0.82],
  ] as const) {
    leaf(ink, pointAt(main, t), angleAt(main, t) + turn, length * size, length * size * 0.36);
  }
  [
    [0.31, w * 0.11, h * 0.3, 74],
    [0.58, w * 0.095, h * 0.24, 108],
  ].forEach(([t, rx, drop, degrees], i) => {
    const from = pointAt(main, t!);
    const center: Point = [from[0] + (i ? 10 : -6), from[1] + drop! + rx! * 0.4];
    ink.line.push(
      `M${xy(from)}Q${xy([from[0] + 12, from[1] + drop! * 0.4])} ${xy([center[0], center[1] - rx! - 6])}`,
    );
    fruit(ink, center, degrees!, rx!, seed + i * 9);
  });
  return (
    `<path d="${ink.line.join('')}"/><path class="hair" d="${ink.hair.join('')}"/>` +
    `<path class="fruit" d="${ink.fruit.join('')}"/>` +
    `<path class="pores" d="${ink.dots.join('')}"/><path class="shine" d="${ink.shine.join('')}"/>`
  );
}

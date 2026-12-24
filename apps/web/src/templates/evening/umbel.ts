// Wild carrot umbel: rays from one node, each carrying a small umbellet of five-petal florets.
// Deterministic (same seed, same drawing). Ported from design/directions/src/lib; strokes of one
// weight are joined into a single path to keep the server-rendered markup small.
type Point = [number, number];
type Curve = [Point, Point, Point, Point];

const random = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const round = (n: number) => Math.round(n * 10) / 10;
const xy = (p: Point) => `${round(p[0])} ${round(p[1])}`;
const add = (a: Point, b: Point): Point => [a[0] + b[0], a[1] + b[1]];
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
}

/** A stem as a tapering pair of lines. */
function stem(ink: Ink, c: Curve, from: number, to: number): void {
  for (const sign of [1, -1]) {
    const offset = c.map((p, i) => {
      const t = i / 3;
      const normal = angleAt(c, Math.min(0.98, Math.max(0.02, t))) + 90 * sign;
      return add(p, polar(normal, (from + (to - from) * t) / 2));
    }) as Curve;
    ink.line.push(curvePath(offset));
  }
}

function head(
  ink: Ink,
  node: Point,
  center: Point,
  rx: number,
  ry: number,
  seed: number,
  floret: number,
): void {
  const next = random(seed);
  const clusters = 19;
  for (let i = 0; i < clusters; i++) {
    const a = i * 137.508;
    const rad = Math.sqrt((i + 0.6) / clusters);
    const k: Point = [
      center[0] + Math.cos((a * Math.PI) / 180) * rx * rad,
      center[1] + Math.sin((a * Math.PI) / 180) * ry * rad + ry * 0.55 * rad * rad,
    ];
    const hub: Point = [k[0], k[1] + floret * 3.4];
    const mid: Point = [node[0] + (hub[0] - node[0]) * 0.22, node[1] + (hub[1] - node[1]) * 0.72];
    ink.line.push(`M${xy(node)}Q${xy(mid)} ${xy(hub)}`);
    const flowers = 8 + Math.floor(next() * 4);
    for (let j = 0; j < flowers; j++) {
      const angle = j * 137.508 + next() * 20;
      const reach = Math.sqrt((j + 0.5) / flowers) * floret * 4.6;
      const p: Point = [
        k[0] + Math.cos((angle * Math.PI) / 180) * reach,
        k[1] + Math.sin((angle * Math.PI) / 180) * reach * 0.62,
      ];
      ink.hair.push(`M${xy(hub)}Q${xy([p[0], hub[1] - floret])} ${xy(p)}`);
      const turn = next() * 72;
      let petals = '';
      for (let q = 0; q < 5; q++) {
        const d = turn + q * 72;
        const c1 = add(p, polar(d - 30, floret * 1.25));
        const c2 = add(p, polar(d + 30, floret * 1.25));
        petals += `M${xy(p)}C${xy(c1)} ${xy(c2)} ${xy(p)}`;
      }
      ink.line.push(petals);
    }
  }
}

function frond(ink: Ink, base: Point, degrees: number, length: number, seed: number): void {
  const next = random(seed);
  const c: Curve = [
    base,
    add(base, polar(degrees - 14, length * 0.36)),
    add(base, polar(degrees - 2, length * 0.7)),
    add(base, polar(degrees + 10, length)),
  ];
  ink.line.push(curvePath(c));
  for (let i = 1; i < 8; i++) {
    const t = i / 8.4;
    const p = pointAt(c, t);
    for (const side of [-1, 1]) {
      const d = angleAt(c, t) + side * (34 + next() * 14);
      const l = length * 0.26 * (1 - t * 0.7);
      const end = add(p, polar(d - side * 8, l));
      ink.hair.push(`M${xy(p)}Q${xy(add(p, polar(d + side * 6, l * 0.55)))} ${xy(end)}`);
      const q = add(p, polar(d, l * 0.55));
      ink.hair.push(`M${xy(q)}l${xy(polar(d - side * 38, l * 0.34))}`);
    }
  }
}

export const UMBEL_VIEW = { width: 420, height: 600 };

function draw(seed: number): string {
  const { width: w, height: h } = UMBEL_VIEW;
  const ink: Ink = { line: [], hair: [] };
  const first: Point = [w * 0.57, h * 0.43];
  const second: Point = [w * 0.24, h * 0.6];
  const main: Curve = [[w * 0.46, h * 1.02], [w * 0.5, h * 0.8], [w * 0.6, h * 0.64], first];
  const side: Curve = [pointAt(main, 0.34), [w * 0.34, h * 0.78], [w * 0.27, h * 0.7], second];
  stem(ink, main, 5, 2.6);
  stem(ink, side, 3, 1.6);
  head(ink, first, [w * 0.57, h * 0.17], w * 0.34, h * 0.105, seed, 3.3);
  head(ink, second, [w * 0.23, h * 0.43], w * 0.18, h * 0.062, seed + 5, 2.7);
  frond(ink, pointAt(main, 0.5), -28, w * 0.36, seed + 2);
  frond(ink, pointAt(main, 0.16), 212, w * 0.34, seed + 3);
  return `<path d="${ink.line.join('')}"/><path class="hair" d="${ink.hair.join('')}"/>`;
}

/** Inner markup of an SVG with the UMBEL_VIEW box. Drawn once per process. */
export const UMBEL = draw(11);

import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { GeneratedImage, ImageProvider, ImageRequest } from './image.js';

/**
 * Local stand-in for a picture generator: watercolour washes and botanical line work drawn as
 * SVG and rasterised. The same prompt always gives the same picture, and there is never any
 * lettering in it.
 */

interface Scheme {
  match?: RegExp;
  /** Two or three wash colours and one darker colour for stems and leaves. */
  washes: [string, string, string];
  line: string;
}

const SCHEMES: Scheme[] = [
  {
    match: /мор|sea|morz|ocean|блакит|blue|син|niebie|błękit/i,
    washes: ['#6f9fb3', '#9cc0c4', '#d9c39a'],
    line: '#2f5e6e',
  },
  {
    match: /троянд|піон|рожев|rose|pink|peony|r[oó][zż]|piwon/i,
    washes: ['#d98f9d', '#e9bfae', '#9fae8b'],
    line: '#7c5560',
  },
  {
    match: /лаванд|бузок|фіолет|lavender|lilac|lawend|fiolet|bez/i,
    washes: ['#9d8ab8', '#c3b2d6', '#9db08e'],
    line: '#56486e',
  },
  {
    match: /осін|autumn|jesie|теракот|terra|rust|рустик|boho|сух|wheat|колос/i,
    washes: ['#c87a4a', '#dbac67', '#a89a6c'],
    line: '#7a4a2c',
  },
  { washes: ['#8aa17c', '#bcc9a0', '#d8c28e'], line: '#4a5c3c' },
  { washes: ['#b9837a', '#d7ae93', '#94a48f'], line: '#5f4a44' },
  { washes: ['#7e95ad', '#b4bfc9', '#c9ad86'], line: '#3d4d63' },
];

type Random = () => number;

function seeded(prompt: string): Random {
  let state = createHash('sha256').update(prompt).digest().readUInt32BE(0) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

const f = (n: number) => Math.round(n * 10) / 10;
const between = (random: Random, from: number, to: number) => from + (to - from) * random();

/** A closed, uneven, smooth outline: the shape a drop of paint leaves. */
function blob(random: Random, cx: number, cy: number, rx: number, ry: number): string {
  const points = Array.from({ length: 9 }, (_, i) => {
    const angle = (i / 9) * Math.PI * 2;
    const reach = between(random, 0.72, 1.22);
    return [cx + Math.cos(angle) * rx * reach, cy + Math.sin(angle) * ry * reach] as const;
  });
  const mid = (a: readonly [number, number], b: readonly [number, number]) =>
    `${f((a[0] + b[0]) / 2)} ${f((a[1] + b[1]) / 2)}`;
  return (
    `M${mid(points[8]!, points[0]!)}` +
    points.map((p, i) => `Q${f(p[0])} ${f(p[1])} ${mid(p, points[(i + 1) % 9]!)}`).join('') +
    'Z'
  );
}

/** Pigment pools at the rim of a wash, so each layer gets a faint darker edge. */
function wash(
  random: Random,
  [cx, cy, rx, ry]: [number, number, number, number],
  color: string,
  opacity: number,
): string {
  return [1, 0.82, 0.6]
    .map(
      (share, i) =>
        `<path d="${blob(random, cx + between(random, -rx, rx) * 0.12 * i, cy + between(random, -ry, ry) * 0.12 * i, rx * share, ry * share)}" fill="${color}" fill-opacity="${f(opacity * (1 - i * 0.18))}" stroke="${color}" stroke-opacity="${f(opacity * 0.9)}" stroke-width="2"/>`,
    )
    .join('');
}

function leaf(x: number, y: number, degrees: number, length: number, color: string): string {
  const w = length * 0.34;
  return `<g transform="translate(${f(x)} ${f(y)}) rotate(${f(degrees)})"><path d="M0 0Q${f(length * 0.45)} ${f(-w)} ${f(length)} 0Q${f(length * 0.45)} ${f(w)} 0 0Z" fill="${color}" fill-opacity="0.42" stroke="${color}" stroke-width="1.6"/><path d="M0 0Q${f(length * 0.5)} ${f(-w * 0.1)} ${f(length * 0.82)} 0" fill="none" stroke="${color}" stroke-width="1"/></g>`;
}

/** A curving stem with leaves on alternating sides. */
function spray(
  random: Random,
  from: [number, number],
  bend: [number, number],
  to: [number, number],
  size: number,
  color: string,
): string {
  const at = (t: number, i: 0 | 1) =>
    (1 - t) * (1 - t) * from[i] + 2 * (1 - t) * t * bend[i] + t * t * to[i];
  const slope = (t: number) =>
    (Math.atan2(
      2 * (1 - t) * (bend[1] - from[1]) + 2 * t * (to[1] - bend[1]),
      2 * (1 - t) * (bend[0] - from[0]) + 2 * t * (to[0] - bend[0]),
    ) *
      180) /
    Math.PI;
  let out = `<path d="M${f(from[0])} ${f(from[1])}Q${f(bend[0])} ${f(bend[1])} ${f(to[0])} ${f(to[1])}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round"/>`;
  const count = 9;
  for (let i = 0; i < count; i += 1) {
    const t = 0.12 + (i / count) * 0.86;
    const side = i % 2 ? 1 : -1;
    out += leaf(
      at(t, 0),
      at(t, 1),
      slope(t) + side * between(random, 32, 58),
      size * between(random, 0.7, 1.15) * (1 - t * 0.35),
      color,
    );
  }
  return out + leaf(to[0], to[1], slope(1), size * 0.6, color);
}

function flower(random: Random, x: number, y: number, radius: number, color: string, line: string) {
  const turn = between(random, 0, 72);
  const petals = Array.from({ length: 5 }, (_, i) => {
    const angle = turn + i * 72;
    return `<ellipse cx="${f(radius * 0.55)}" cy="0" rx="${f(radius * 0.62)}" ry="${f(radius * 0.42)}" transform="rotate(${f(angle)})" fill="${color}" fill-opacity="0.5" stroke="${color}" stroke-width="1.4"/>`;
  }).join('');
  const dots = Array.from({ length: 7 }, () => {
    const angle = between(random, 0, Math.PI * 2);
    const reach = between(random, 0, radius * 0.24);
    return `<circle cx="${f(Math.cos(angle) * reach)}" cy="${f(Math.sin(angle) * reach)}" r="${f(radius * 0.045)}" fill="${line}"/>`;
  }).join('');
  return `<g transform="translate(${f(x)} ${f(y)})">${petals}${dots}</g>`;
}

function document(width: number, height: number, ground: string, paint: string, ink: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<filter id="w" x="-20%" y="-20%" width="140%" height="140%"><feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="3" seed="7"/><feDisplacementMap in="SourceGraphic" scale="${f(Math.min(width, height) * 0.07)}" xChannelSelector="R" yChannelSelector="G"/><feGaussianBlur stdDeviation="1.6"/></filter>
<rect width="100%" height="100%" fill="${ground}"/><g filter="url(#w)">${paint}</g>${ink}</svg>`;
}

type Painter = (
  random: Random,
  width: number,
  height: number,
  scheme: Scheme,
) => [string, string, string];

const vignette: Painter = (random, w, h, { washes, line }) => {
  const cx = w / 2;
  const cy = h * 0.56;
  const paint =
    wash(random, [cx, cy, w * 0.24, h * 0.3], washes[0], 0.24) +
    wash(random, [cx - w * 0.2, cy + h * 0.05, w * 0.16, h * 0.2], washes[1], 0.22) +
    wash(random, [cx + w * 0.22, cy - h * 0.06, w * 0.17, h * 0.22], washes[2], 0.2);
  let ink = '';
  for (const side of [-1, 1]) {
    ink += spray(
      random,
      [cx + side * w * 0.03, cy + h * 0.12],
      [cx + side * w * 0.22, cy + h * between(random, 0.14, 0.24)],
      [cx + side * w * 0.43, cy - h * between(random, 0.1, 0.24)],
      h * 0.14,
      line,
    );
    ink += spray(
      random,
      [cx, cy],
      [cx + side * w * 0.04, cy - h * 0.24],
      [cx + side * w * between(random, 0.14, 0.22), cy - h * between(random, 0.34, 0.44)],
      h * 0.11,
      line,
    );
  }
  ink += flower(random, cx, cy, h * 0.17, washes[0], line);
  ink += flower(random, cx - w * 0.13, cy + h * 0.08, h * 0.1, washes[2], line);
  ink += flower(random, cx + w * 0.12, cy + h * 0.05, h * 0.115, washes[1], line);
  return ['#ffffff', paint, ink];
};

const monogram: Painter = (random, w, h, { washes, line }) => {
  const cx = w / 2;
  const cy = h / 2;
  const radius = Math.min(w, h) * 0.34;
  let paint = '';
  for (let i = 0; i < 7; i += 1) {
    const angle = between(random, 0, Math.PI * 2);
    paint += wash(
      random,
      [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius, radius * 0.3, radius * 0.24],
      washes[i % 3]!,
      0.2,
    );
  }
  let ink = '';
  // Two branches rise from the foot and stop short of meeting at the top.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 26; i += 1) {
      const angle = Math.PI / 2 - side * (i / 26) * Math.PI * 0.86;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;
      const tangent = (angle * 180) / Math.PI - side * 90;
      const out = i % 2 ? 1 : -1;
      ink += leaf(x, y, tangent + out * between(random, 24, 44), radius * 0.2, line);
    }
    const end = Math.PI / 2 - side * Math.PI * 0.86;
    ink += `<path d="M${f(cx)} ${f(cy + radius)}A${f(radius)} ${f(radius)} 0 0 ${side === 1 ? 0 : 1} ${f(cx + Math.cos(end) * radius)} ${f(cy + Math.sin(end) * radius)}" fill="none" stroke="${line}" stroke-width="2"/>`;
  }
  ink += flower(random, cx, cy + radius, radius * 0.19, washes[0], line);
  return ['#ffffff', paint, ink];
};

const background: Painter = (random, w, h, { washes, line }) => {
  const spots: [number, number][] = [
    [0.06, 0.05],
    [0.96, 0.12],
    [0.02, 0.56],
    [1, 0.72],
    [0.12, 0.98],
    [0.82, 0.99],
  ];
  const paint = spots
    .map(([x, y], i) =>
      wash(
        random,
        [x * w, y * h, w * between(random, 0.2, 0.34), h * between(random, 0.09, 0.17)],
        washes[i % 3]!,
        0.1,
      ),
    )
    .join('');
  const ink = `<g opacity="0.35">${spray(random, [-10, h * 0.86], [w * 0.14, h * 0.82], [w * 0.22, h * 0.68], w * 0.06, line)}${spray(random, [w + 10, h * 0.14], [w * 0.86, h * 0.18], [w * 0.78, h * 0.3], w * 0.06, line)}</g>`;
  return ['#fdfcf9', paint, ink];
};

const scene: Painter = (random, w, h, { washes, line }) => {
  let paint = wash(
    random,
    [w * between(random, 0.3, 0.7), h * 0.3, w * 0.17, w * 0.17],
    washes[2],
    0.55,
  );
  [0.62, 0.74, 0.88].forEach((level, i) => {
    paint += wash(
      random,
      [w * between(random, 0.1, 0.9), h * (level + 0.12), w * 0.85, h * 0.18],
      washes[i % 2]!,
      0.34 + i * 0.1,
    );
  });
  let ink = '';
  for (let i = 0; i < 5; i += 1) {
    const x = w * between(random, 0.05, 0.95);
    ink += spray(
      random,
      [x, h + 10],
      [x + between(random, -60, 60), h * 0.88],
      [x + between(random, -120, 120), h * between(random, 0.62, 0.78)],
      w * 0.06,
      line,
    );
  }
  return ['#f3eee4', paint, ink];
};

const KINDS: [RegExp, Painter][] = [
  [/monogram/i, monogram],
  [/vignette/i, vignette],
  [/background/i, background],
];

export class FakeImage implements ImageProvider {
  readonly name = 'fake';

  async generate({ prompt, width, height }: ImageRequest): Promise<GeneratedImage> {
    const random = seeded(prompt);
    // The first word after the frame names the subject, so only that part picks the colours.
    const subject = /(?:vignette of|inspired by) (.*?),/i.exec(prompt)?.[1] ?? prompt;
    const scheme =
      SCHEMES.find((s) => s.match?.test(subject)) ??
      SCHEMES.filter((s) => !s.match)[Math.floor(random() * 3)]!;
    const painter = KINDS.find(([kind]) => kind.test(prompt))?.[1] ?? scene;
    const [ground, paint, ink] = painter(random, width, height, scheme);
    const data = await sharp(Buffer.from(document(width, height, ground, paint, ink)))
      .png()
      .toBuffer();
    return { data, mimeType: 'image/png', width, height };
  }
}

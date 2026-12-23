// Procedural botanical line drawings (engraving style). Deterministic: same seed, same drawing.
const rng = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const f = (n) => Math.round(n * 10) / 10;
const P = (p) => `${f(p[0])} ${f(p[1])}`;
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, s) => [a[0] * s, a[1] * s];
const polar = (deg, r = 1) => [Math.cos((deg * Math.PI) / 180) * r, Math.sin((deg * Math.PI) / 180) * r];
const bez = (c, t) => {
  const u = 1 - t;
  return [0, 1].map((i) => u * u * u * c[0][i] + 3 * u * u * t * c[1][i] + 3 * u * t * t * c[2][i] + t * t * t * c[3][i]);
};
const tan = (c, t) => {
  const u = 1 - t;
  const d = [0, 1].map((i) => 3 * u * u * (c[1][i] - c[0][i]) + 6 * u * t * (c[2][i] - c[1][i]) + 3 * t * t * (c[3][i] - c[2][i]));
  return (Math.atan2(d[1], d[0]) * 180) / Math.PI;
};
const curve = (c) => `M${P(c[0])}C${P(c[1])} ${P(c[2])} ${P(c[3])}`;

// A stem drawn as a tapering pair of lines.
function stem(c, w0, w1) {
  const side = (s) => {
    const q = c.map((p, i) => {
      const t = i / 3;
      const n = polar(tan(c, Math.min(0.98, Math.max(0.02, t))) + 90 * s, (w0 + (w1 - w0) * t) / 2);
      return add(p, n);
    });
    return curve(q);
  };
  return `<path d="${side(1)}"/><path d="${side(-1)}"/>`;
}

// Lanceolate leaf with midrib and engraved hatching on the shaded half.
function leaf(base, deg, len, wid, bend, hatch) {
  const d = polar(deg);
  const n = polar(deg + 90);
  const at = (t, o) => add(add(base, mul(d, len * t)), mul(n, o + bend * len * t * t));
  const tip = at(1, 0);
  const petiole = at(0.1, 0);
  const up = [petiole, at(0.3, wid * 0.62), at(0.7, wid * 0.56), tip];
  const dn = [petiole, at(0.3, -wid * 0.62), at(0.7, -wid * 0.5), tip];
  const rib = [petiole, at(0.35, wid * 0.03), at(0.62, wid * 0.02), at(0.9, 0)];
  let s = `<path d="M${P(base)}L${P(petiole)}"/><path d="${curve(up)}"/><path d="${curve(dn)}"/><path class="hair" d="${curve(rib)}"/>`;
  if (hatch) {
    const count = Math.max(5, Math.round(len / 5));
    for (let i = 1; i < count; i++) {
      const t = i / count;
      const a = bez(rib, t * 0.9);
      const b = bez(dn, Math.min(0.97, t + 0.11));
      const e = [a[0] + (b[0] - a[0]) * 0.82, a[1] + (b[1] - a[1]) * 0.82];
      const m = add([(a[0] + e[0]) / 2, (a[1] + e[1]) / 2], mul(d, len * 0.025));
      s += `<path class="hair" d="M${P(a)}Q${P(m)} ${P(e)}"/>`;
    }
  }
  return s;
}

function olive(at, deg, rx) {
  const c = add(at, polar(deg, rx * 2.1));
  const ry = rx * 0.7;
  let s = `<path d="M${P(at)}Q${P(add(at, polar(deg - 18, rx)))} ${P(add(c, polar(deg + 180, rx)))}"/>`;
  s += `<g transform="rotate(${f(deg)} ${P(c)})"><ellipse cx="${f(c[0])}" cy="${f(c[1])}" rx="${f(rx)}" ry="${f(ry)}"/>`;
  for (let i = 0; i < 4; i++) {
    const k = 0.34 + i * 0.17;
    s += `<path class="hair" d="M${f(c[0] - rx * 0.7 + i * 1.4)} ${f(c[1] + ry * k)}Q${f(c[0])} ${f(c[1] + ry * (k + 0.34))} ${f(c[0] + rx * (0.8 - i * 0.12))} ${f(c[1] + ry * k * 0.6)}"/>`;
  }
  return s + '</g>';
}

export function oliveBranch({ w = 600, h = 200, seed = 7, stroke = 1, color = 'currentColor', curveIn, leaves = 17, scale = 1, fruits = 5, cls = '' } = {}) {
  const r = rng(seed);
  const c = curveIn || [[w * 0.04, h * 0.66], [w * 0.3, h * 0.36], [w * 0.62, h * 0.72], [w * 0.95, h * 0.42]];
  let s = stem(c, 3.2 * scale, 0.8 * scale);
  const L = Math.min(w, 700) * 0.15 * scale;
  for (let i = 0; i < leaves; i++) {
    const t = 0.07 + (i / leaves) * 0.9;
    const side = i % 2 ? 1 : -1;
    const base = bez(c, t);
    const len = L * (0.72 + 0.38 * Math.sin(Math.PI * Math.min(1, t * 1.05))) * (0.86 + r() * 0.26);
    s += leaf(base, tan(c, t) + side * (30 + r() * 22), len, len * (0.2 + r() * 0.05), -side * (0.05 + r() * 0.1), r() > 0.3);
  }
  s += leaf(c[3], tan(c, 1) - 4, L * 0.66, L * 0.14, 0.05, true);
  for (let i = 0; i < fruits; i++) {
    const t = 0.2 + (i / fruits) * 0.62 + r() * 0.05;
    const side = i % 2 ? -1 : 1;
    s += olive(bez(c, t), tan(c, t) + side * (62 + r() * 35), L * 0.11 * (0.9 + r() * 0.25));
  }
  return svg(w, h, s, stroke, color, cls);
}

// Wild carrot umbel: rays from one node, each carrying a small umbellet of five-petal florets.
function umbelHead(node, center, rx, ry, seed, floret) {
  const r = rng(seed);
  let s = '';
  const clusters = [];
  const N = 19;
  for (let i = 0; i < N; i++) {
    const a = i * 137.508;
    const rad = Math.sqrt((i + 0.6) / N);
    clusters.push([center[0] + Math.cos((a * Math.PI) / 180) * rx * rad, center[1] + Math.sin((a * Math.PI) / 180) * ry * rad + ry * 0.55 * rad * rad]);
  }
  for (const k of clusters) {
    const hub = [k[0], k[1] + floret * 3.4];
    const mid = [node[0] + (hub[0] - node[0]) * 0.22, node[1] + (hub[1] - node[1]) * 0.72];
    s += `<path d="M${P(node)}Q${P(mid)} ${P(hub)}"/>`;
    const m = 9 + Math.floor(r() * 4);
    for (let j = 0; j < m; j++) {
      const a = j * 137.508 + r() * 20;
      const rad = Math.sqrt((j + 0.5) / m) * floret * 4.6;
      const p = [k[0] + Math.cos((a * Math.PI) / 180) * rad, k[1] + Math.sin((a * Math.PI) / 180) * rad * 0.62];
      s += `<path class="hair" d="M${P(hub)}Q${P([p[0], hub[1] - floret])} ${P(p)}"/>`;
      const o = r() * 72;
      let petals = '';
      for (let q = 0; q < 5; q++) {
        const d = o + q * 72;
        const c1 = add(p, polar(d - 30, floret * 1.25));
        const c2 = add(p, polar(d + 30, floret * 1.25));
        petals += `M${P(p)}C${P(c1)} ${P(c2)} ${P(p)}`;
      }
      s += `<path d="${petals}"/>`;
    }
  }
  return s;
}

function frond(base, deg, len, seed) {
  const r = rng(seed);
  const c = [base, add(base, polar(deg - 14, len * 0.36)), add(base, polar(deg - 2, len * 0.7)), add(base, polar(deg + 10, len))];
  let s = `<path d="${curve(c)}"/>`;
  for (let i = 1; i < 8; i++) {
    const t = i / 8.4;
    const p = bez(c, t);
    for (const side of [-1, 1]) {
      const d = tan(c, t) + side * (34 + r() * 14);
      const l = len * 0.26 * (1 - t * 0.7);
      const e = add(p, polar(d - side * 8, l));
      s += `<path class="hair" d="M${P(p)}Q${P(add(p, polar(d + side * 6, l * 0.55)))} ${P(e)}"/>`;
      const q = add(p, polar(d, l * 0.55));
      s += `<path class="hair" d="M${P(q)}l${P(polar(d - side * 38, l * 0.34))}"/>`;
    }
  }
  return s;
}

export function umbel({ w = 420, h = 560, seed = 11, stroke = 0.9, color = 'currentColor', cls = '' } = {}) {
  const k = w / 420;
  const n1 = [w * 0.57, h * 0.43];
  const n2 = [w * 0.24, h * 0.6];
  const main = [[w * 0.46, h * 1.02], [w * 0.5, h * 0.8], [w * 0.6, h * 0.64], n1];
  const side = [bez(main, 0.34), [w * 0.34, h * 0.78], [w * 0.27, h * 0.7], n2];
  let s = stem(main, 5 * k, 2.6 * k) + stem(side, 3 * k, 1.6 * k);
  s += umbelHead(n1, [w * 0.57, h * 0.17], w * 0.34, h * 0.105, seed, 3.3 * k);
  s += umbelHead(n2, [w * 0.23, h * 0.43], w * 0.18, h * 0.062, seed + 5, 2.7 * k);
  s += frond(bez(main, 0.5), -28, w * 0.36, seed + 2);
  s += frond(bez(main, 0.16), 212, w * 0.34, seed + 3);
  return svg(w, h, s, stroke, color, cls);
}

// Citrus branch: broad veined leaves and stippled fruit, drawn hanging from a woody stem.
function broadLeaf(base, deg, len, wid) {
  const d = polar(deg);
  const n = polar(deg + 90);
  const at = (t, o) => add(add(base, mul(d, len * t)), mul(n, o));
  const tip = at(1.12, len * 0.07);
  const p = at(0.12, 0);
  const up = [p, at(0.24, wid * 0.74), at(0.72, wid * 0.62), tip];
  const dn = [p, at(0.24, -wid * 0.72), at(0.7, -wid * 0.5), tip];
  const rib = [p, at(0.4, wid * 0.04), at(0.7, -wid * 0.02), at(0.93, len * 0.03)];
  let s = `<path d="M${P(base)}L${P(p)}"/><path d="${curve(up)}"/><path d="${curve(dn)}"/><path d="${curve(rib)}"/>`;
  for (let i = 1; i <= 6; i++) {
    const t = i / 7.6;
    const a = bez(rib, t);
    for (const [side, edge] of [[1, up], [-1, dn]]) {
      const b = bez(edge, Math.min(0.95, t + 0.2));
      const e = [a[0] + (b[0] - a[0]) * 0.84, a[1] + (b[1] - a[1]) * 0.84];
      const m = add([(a[0] + e[0]) / 2, (a[1] + e[1]) / 2], mul(n, -side * wid * 0.07));
      s += `<path class="hair" d="M${P(a)}Q${P(m)} ${P(e)}"/>`;
    }
  }
  return s;
}

function lemon(c, deg, rx, seed) {
  const r = rng(seed);
  const ry = rx * 0.74;
  const x = c[0];
  const y = c[1];
  const k = 0.56;
  let s = `<g transform="rotate(${f(deg)} ${P(c)})">`;
  s += `<path class="fruit" d="M${f(x - rx - 7)} ${f(y)}C${f(x - rx * 0.92)} ${f(y - ry * k * 0.4)} ${f(x - rx * k)} ${f(y - ry)} ${f(x)} ${f(y - ry)}C${f(x + rx * k)} ${f(y - ry)} ${f(x + rx * 0.9)} ${f(y - ry * 0.42)} ${f(x + rx + 9)} ${f(y)}C${f(x + rx * 0.9)} ${f(y + ry * 0.46)} ${f(x + rx * k)} ${f(y + ry)} ${f(x)} ${f(y + ry)}C${f(x - rx * k)} ${f(y + ry)} ${f(x - rx * 0.92)} ${f(y + ry * k * 0.5)} ${f(x - rx - 7)} ${f(y)}Z"/>`;
  // Stipple, denser towards the lower shaded side.
  let dots = '';
  for (let i = 0; i < 520; i++) {
    const a = r() * Math.PI * 2;
    const q = Math.sqrt(r()) * 0.93;
    const px = Math.cos(a) * q;
    const py = Math.sin(a) * q;
    const shade = py * 0.8 + px * 0.35 + q * q * 0.5;
    if (r() > shade) continue;
    dots += `M${f(x + px * rx)} ${f(y + py * ry)}h.1`;
  }
  return s + `<path d="${dots}" stroke-width="1.5"/></g>`;
}

export function citrus({ w = 420, h = 300, seed = 4, stroke = 1, color = 'currentColor', cls = '' } = {}) {
  const main = [[-6, h * 0.19], [w * 0.28, h * 0.35], [w * 0.56, h * 0.17], [w * 0.88, h * 0.4]];
  let s = stem(main, 6, 1.6);
  const L = w * 0.25;
  [[0.14, 74, 1], [0.24, -52, 0.82], [0.4, 108, 0.96], [0.52, -46, 0.9], [0.68, 66, 1.04], [0.8, -58, 0.8], [0.97, 24, 0.82]].forEach(([t, a, k]) => {
    s += broadLeaf(bez(main, t), tan(main, t) + a, L * k, L * k * 0.36);
  });
  [[0.31, w * 0.11, h * 0.34, 84], [0.58, w * 0.095, h * 0.27, 100]].forEach(([t, rx, drop, deg], i) => {
    const from = bez(main, t);
    const c = [from[0] + (i ? 10 : -6), from[1] + drop + rx * 0.4];
    s += `<path d="M${P(from)}Q${P([from[0] + 12, from[1] + drop * 0.4])} ${P([c[0], c[1] - rx - 6])}"/>`;
    s += lemon(c, deg, rx, seed + i * 9);
  });
  return svg(w, h, s, stroke, color, cls);
}

function svg(w, h, body, stroke, color, cls) {
  return `<svg class="botanical ${cls}" viewBox="0 0 ${w} ${h}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

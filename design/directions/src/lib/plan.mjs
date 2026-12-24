// Floor plan drawing shared by every screen that shows the hall. Units are plan pixels at 100 %.
const NAMES = ['Олена', 'Ігор', 'Марко', 'Тарас', 'Софія', 'Богдан', 'Юрій', 'Анна', 'Петро', 'Марта', 'Роман', 'Ірина', 'Павло', 'Дарина', 'Остап', 'Віра', 'Левко', 'Ярина', 'Назар', 'Оксана', 'Андрій', 'Наталя', 'Максим', 'Катя', 'Денис', 'Уляна', 'Артем', 'Люба', 'Степан', 'Галина', 'Микола', 'Надія', 'Олег', 'Зоряна', 'Юлія', 'Василь', 'Мирон', 'Лідія', 'Антон', 'Ксенія'];

const POS = [
  [95, 100], [265, 100], [95, 280], [265, 280], [95, 460], [265, 460], [95, 640], [265, 640],
  [885, 100], [1055, 100], [885, 280], [1055, 280], [885, 460], [1055, 460], [885, 640],
  [490, 622], [660, 622],
];

// Seated per round table; with the six at the head table this gives 132 of 150.
const TAKEN = [8, 8, 10, 7, 8, 7, 8, 7, 8, 8, 10, 8, 8, 8, 6, 4, 3];

export function tables() {
  let n = 0;
  return POS.map(([x, y], i) => {
    const taken = TAKEN[i];
    const seats = Array.from({ length: 10 }, (_, s) => (s < taken ? NAMES[n++ % NAMES.length] : null));
    return { no: i + 1, x, y, seats, taken };
  });
}

const n1 = (v) => Math.round(v * 10) / 10;

function roundTable(t, o) {
  const sel = o.selected === t.no;
  let s = `<g class="tbl${sel ? ' is-sel' : ''}"><circle class="top" cx="${t.x}" cy="${t.y}" r="56"/>`;
  t.seats.forEach((name, i) => {
    const a = -90 + i * 36 + 18;
    const c = Math.cos((a * Math.PI) / 180);
    const sn = Math.sin((a * Math.PI) / 180);
    const declined = o.declined && o.declined[0] === t.no && o.declined[1] === i;
    const cls = `seat ${name ? 'on' : 'free'}${declined ? ' declined' : ''}`;
    const sx = n1(t.x + 68 * c);
    const sy = n1(t.y + 68 * sn);
    s += o.square
      ? `<rect class="${cls}" x="${n1(sx - 7.5)}" y="${n1(sy - 7.5)}" width="15" height="15" transform="rotate(${a} ${sx} ${sy})"/>`
      : `<circle class="${cls}" cx="${sx}" cy="${sy}" r="8.5"/>`;
    if (o.names && name) {
      const px = n1(t.x + 52 * c);
      const py = n1(t.y + 52 * sn);
      const flip = c < 0;
      s += `<text class="nm${declined ? ' declined' : ''}" x="${px}" y="${py}" dy="3.4" text-anchor="${flip ? 'start' : 'end'}" transform="rotate(${n1(flip ? a + 180 : a)} ${px} ${py})">${name}</text>`;
    }
  });
  s += `<text class="no" x="${t.x}" y="${t.y + (o.names ? 1 : 5)}" text-anchor="middle">${t.no}</text>`;
  if (o.names) s += `<text class="cnt" x="${t.x}" y="${t.y + 13}" text-anchor="middle">${t.taken}/10</text>`;
  return s + '</g>';
}

function head(o) {
  const names = ['Віра', 'Остап', 'Соломія', 'Данило', 'Ярина', 'Левко'];
  let s = '<g class="tbl head"><rect class="top" x="433" y="82" width="284" height="44" rx="2"/>';
  names.forEach((nm, i) => {
    const x = 455 + i * 48;
    s += `<circle class="seat on" cx="${n1(x)}" cy="68" r="8.5"/>`;
    if (o.names) s += `<text class="nm" x="${n1(x)}" y="96" text-anchor="middle">${nm}</text>`;
  });
  s += '<text class="cnt" x="575" y="117" text-anchor="middle">Президія 6/6</text>';
  return s + '</g>';
}

export function planSVG(o = {}) {
  const opts = { names: true, selected: null, viewBox: '0 0 1150 760', ...o };
  const list = tables();
  let s = '';
  s += '<g class="room"><rect class="wall" x="4" y="4" width="1142" height="752"/>';
  s += '<path class="door" d="M1146 596V700"/><text class="lbl" x="1134" y="651" text-anchor="middle" transform="rotate(-90 1134 648)">ВХІД</text>';
  s += '<rect class="zone" x="429" y="192" width="292" height="292" rx="2"/>';
  for (let i = 1; i < 6; i++) s += `<path class="parquet" d="M${429 + i * 48.6} 192V484"/>`;
  s += '<rect class="zone-label-bg" x="520" y="325" width="110" height="26"/><text class="lbl" x="575" y="342" text-anchor="middle">ТАНЦПОЛ</text>';
  s += '<rect class="fixture" x="430" y="716" width="290" height="40"/><text class="lbl" x="575" y="740" text-anchor="middle">СЦЕНА · МУЗИКАНТИ</text>';
  s += '<rect class="fixture" x="1010" y="600" width="90" height="90" rx="45"/><text class="lbl" x="1055" y="649" text-anchor="middle">БАР</text>';
  s += '<circle class="column" cx="370" cy="190" r="12"/><circle class="column" cx="780" cy="190" r="12"/><circle class="column" cx="370" cy="550" r="12"/><circle class="column" cx="780" cy="550" r="12"/>';
  s += '</g>';
  s += head(opts);
  s += list.map((t) => roundTable(t, opts)).join('');
  if (opts.rule) {
    // Broken "keep apart" rule between two seats of table 3.
    const t = list[2];
    const p = (i) => {
      const a = ((-72 + i * 36) * Math.PI) / 180;
      return [n1(t.x + 68 * Math.cos(a)), n1(t.y + 68 * Math.sin(a))];
    };
    const [a, b] = [p(1), p(2)];
    s += `<g class="rule"><circle cx="${a[0]}" cy="${a[1]}" r="13"/><circle cx="${b[0]}" cy="${b[1]}" r="13"/><path d="M${a[0]} ${a[1]}Q${t.x + 110} ${t.y - 10} ${b[0]} ${b[1]}"/></g>`;
  }
  if (opts.guides && opts.selected) {
    const t = list.find((x) => x.no === opts.selected);
    const b = { x: t.x - 84, y: t.y - 84, w: 168, h: 168 };
    s += `<g class="guides"><path class="snap" d="M${t.x} 12V748"/><path class="snap" d="M${t.x - 250} ${t.y}H${t.x + 200}"/>`;
    s += `<path class="dim" d="M${t.x - 34} ${t.y - 123}V${t.y - 57}M${t.x - 39} ${t.y - 123}h10M${t.x - 39} ${t.y - 57}h10"/>`;
    s += `<g transform="translate(${t.x - 66} ${t.y - 96})"><rect class="dchip" x="-25" y="-9" width="50" height="18" rx="3"/><text class="dchip-t" y="3.5" text-anchor="middle">109 см</text></g>`;
    s += `<rect class="selbox" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}"/>`;
    for (const [hx, hy] of [[0, 0], [0.5, 0], [1, 0], [0, 0.5], [1, 0.5], [0, 1], [0.5, 1], [1, 1]]) s += `<rect class="handle" x="${b.x + hx * b.w - 4}" y="${b.y + hy * b.h - 4}" width="8" height="8"/>`;
    s += `<path class="selbox" d="M${t.x} ${b.y}v-18"/><circle class="handle" cx="${t.x}" cy="${b.y - 23}" r="5"/>`;
    s += `<g transform="translate(${t.x} ${t.y + 90})"><rect class="dchip" x="-40" y="-10" width="80" height="19" rx="3"/><text class="dchip-t" y="3" text-anchor="middle">Ø 180 см</text></g></g>`;
  }
  return `<svg class="plan" viewBox="${opts.viewBox}" preserveAspectRatio="${opts.par || 'xMidYMid meet'}" role="img" aria-label="План залу, 18 столів">${s}</svg>`;
}

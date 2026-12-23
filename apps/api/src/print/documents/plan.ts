/** The hall plan at a true scale, with a scale bar and, on request, the names. */
import {
  boundsOf,
  CHAIR_SIZE_CM,
  circleOverlapsPolygon,
  describeElement,
  fitName,
  isTableType,
  layoutSeatLabels,
  polygonsOverlap,
  rotatePoint,
  seatsOf,
  toPlan,
  type DrawnElement,
  type PersonName,
  type Point,
  type Primitive,
  type SeatLabel,
} from '@wp/core/floor';
import {
  compareTables,
  paperMm,
  planLayout,
  scaleBarCm,
  type Box,
  type PaperSize,
  type PlanLayout,
  type PlanScale,
  type PlanTile,
} from '@wp/core/print';
import { coupleLine, esc, type DocumentContext, type DocumentPart } from '../html.js';
import { fill } from '../strings.js';

export type PlanElement = DrawnElement & { id: string; zIndex: number };

export interface PlanData {
  widthCm: number;
  heightCm: number;
  elements: PlanElement[];
  /** Seated guests by element and seat index. */
  seats: ReadonlyMap<string, ReadonlyMap<number, PersonName>>;
}

export interface PlanOptions {
  paper: PaperSize;
  names: boolean;
  /** Event name and date under the title. */
  subtitle: string;
}

/** Names on the drawing only where they stay readable. */
const NAMES_UP_TO: PlanScale = 100;

/** The hall together with whatever stands outside its walls. */
export function planBox({ widthCm, heightCm, elements }: PlanData): Box {
  let [minX, minY, maxX, maxY] = [0, 0, widthCm, heightCm];
  for (const element of elements) {
    const b = boundsOf(element, { seats: true });
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  // Half the wall line, so it is not cut at the edge of the drawing.
  const pad = 4;
  return {
    x: minX - pad,
    y: minY - pad,
    width: maxX - minX + 2 * pad,
    height: maxY - minY + 2 * pad,
  };
}

const FIXTURE_FILL: Partial<Record<Primitive['kind'] | string, string>> = {
  stage: '#efeee9',
  bar: '#efeee9',
  dance_floor: '#ffffff',
  column: '#8b8473',
};

type Measure = (text: string, size: number) => number;

/** The rectangle a name covers, in plan coordinates. */
function labelOutline(label: SeatLabel, width: number, size: number): Point[] {
  const start = label.align === 'start' ? 0 : label.align === 'end' ? -width : -width / 2;
  return [
    { x: start, y: -size * 0.55 },
    { x: start + width, y: -size * 0.55 },
    { x: start + width, y: size * 0.55 },
    { x: start, y: size * 0.55 },
  ].map((corner) => {
    const at = rotatePoint(corner, label.rotation);
    return { x: label.x + at.x, y: label.y + at.y };
  });
}

/**
 * The per-table layout cannot see the neighbours, so names that run into another table, a
 * fixture or an earlier name are shortened here, down to initials, or left to the list.
 */
function placeNames(
  data: PlanData,
  elements: readonly PlanElement[],
  size: number,
  measure: Measure,
  cm: (mm: number) => number,
): SeatLabel[] {
  const chairs = elements.flatMap((element) =>
    seatsOf(element).map((seat) => ({ element: element.id, centre: { x: seat.x, y: seat.y } })),
  );
  const solids = elements
    .filter((e) => e.type !== 'label')
    .map((e) => {
      const corners = [
        { x: -e.w / 2, y: -e.h / 2 },
        { x: e.w / 2, y: -e.h / 2 },
        { x: e.w / 2, y: e.h / 2 },
        { x: -e.w / 2, y: e.h / 2 },
      ];
      return { element: e.id, outline: corners.map((p) => toPlan(e, p)) };
    });
  const taken: Point[][] = [];
  const placed: SeatLabel[] = [];

  for (const element of elements) {
    const seated = data.seats.get(element.id);
    if (!seated || !isTableType(element.type)) continue;
    const labels = layoutSeatLabels(element, seated, {
      fontSize: size,
      measure,
      maxWidth: cm(17),
      reserveRadius: cm(4),
      placement: 'outside',
    });
    const free = (box: Point[]) =>
      !taken.some((other) => polygonsOverlap(box, other)) &&
      !chairs.some(
        (c) => c.element !== element.id && circleOverlapsPolygon(c.centre, CHAIR_SIZE_CM / 2, box),
      ) &&
      !solids.some((s) => s.element !== element.id && polygonsOverlap(box, s.outline));
    for (const label of labels) {
      if (label.hidden) continue;
      let { text, width } = label;
      let box = labelOutline(label, width, size);
      while (!free(box)) {
        const shorter = fitName(seated.get(label.index)!, width * 0.8, size, measure);
        if (shorter === null || measure(shorter, size) >= width) {
          text = '';
          break;
        }
        text = shorter;
        width = measure(shorter, size);
        box = labelOutline(label, width, size);
      }
      if (!text) continue;
      taken.push(box);
      placed.push({ ...label, text, width });
    }
  }
  return placed;
}

/** Line widths and text sizes are given on paper, so they are turned into plan centimetres. */
function drawing(
  data: PlanData,
  scale: PlanScale,
  context: DocumentContext,
  names: boolean,
): string {
  const cm = (mm: number) => Math.round(((mm * scale) / 10) * 100) / 100;
  const elements = [...data.elements].sort((a, b) => a.zIndex - b.zIndex);
  const bodies: string[] = [];
  const texts: string[] = [];
  const measure: Measure = (text, size) => [...text].length * size * 0.56;
  const labels = names
    ? placeNames(data, elements, cm(1.7), measure, cm).map((label) => {
        const anchor = label.align === 'center' ? 'middle' : label.align;
        return `<text x="${label.x}" y="${label.y}" font-size="${cm(1.7)}" text-anchor="${anchor}" dominant-baseline="central" transform="rotate(${label.rotation} ${label.x} ${label.y})" class="plan-name">${esc(label.text)}</text>`;
      })
    : [];

  for (const element of elements) {
    const described = describeElement(element);
    const seated = data.seats.get(element.id);
    const shapes = described.shapes.map((shape) => {
      switch (shape.kind) {
        case 'circle':
          return `<circle cx="${shape.cx}" cy="${shape.cy}" r="${shape.r}" fill="${FIXTURE_FILL[shape.role] ?? '#fff'}" stroke="var(--ink)" stroke-width="${cm(0.3)}"/>`;
        case 'path':
          if (shape.role === 'joint') {
            return `<path d="${shape.d}" fill="none" stroke="var(--rule)" stroke-width="${cm(0.2)}"/>`;
          }
          return `<path d="${shape.d}" fill="${FIXTURE_FILL[shape.role] ?? '#fff'}" stroke="var(--ink)" stroke-width="${cm(0.3)}"${
            shape.role === 'dance_floor' ? ` stroke-dasharray="${cm(1.6)} ${cm(1)}"` : ''
          }/>`;
        case 'chair':
          return `<circle cx="${shape.cx}" cy="${shape.cy}" r="${shape.r - cm(0.1)}" fill="${seated?.has(shape.index) ? 'var(--rule)' : '#fff'}" stroke="var(--muted)" stroke-width="${cm(0.18)}"/>`;
        default:
          return '';
      }
    });
    bodies.push(
      `<g transform="translate(${element.x} ${element.y}) rotate(${element.rotation})">${shapes.join('')}</g>`,
    );

    for (const shape of described.shapes) {
      if (shape.kind !== 'text') continue;
      const at = toPlan(element, { x: shape.x, y: shape.y });
      const table = shape.role === 'table-label';
      // The number may not be taller than the table it stands on.
      const room = Math.min(element.w, element.h);
      const size = table ? Math.min(cm(5.6), room * 0.62) : Math.min(cm(3), room * 0.5);
      texts.push(
        `<text x="${at.x}" y="${at.y}" font-size="${size}" text-anchor="middle" dominant-baseline="central" class="${table ? 'plan-number' : 'plan-caption'}">${esc(shape.text)}</text>`,
      );
    }
  }

  const wall = `<rect x="0" y="0" width="${data.widthCm}" height="${data.heightCm}" fill="none" stroke="var(--ink)" stroke-width="${cm(0.6)}" data-role="wall"/>`;
  return `${wall}${bodies.join('')}${labels.join('')}${texts.join('')}`;
}

function scaleBar(scale: PlanScale, context: DocumentContext): string {
  const total = scaleBarCm(scale);
  const width = paperMm(total, scale);
  const parts = total === 1000 ? 5 : total === 500 ? 5 : 4;
  const step = width / parts;
  const blocks = Array.from(
    { length: parts },
    (_, i) =>
      `<rect x="${1 + i * step}" y="1" width="${step}" height="2.200" fill="${i % 2 ? '#fff' : 'var(--ink)'}" stroke="var(--ink)" stroke-width="0.2"/>`,
  ).join('');
  const metres = (value: number) =>
    fill(context.strings.metres, {
      count: new Intl.NumberFormat(context.locale).format(value / 100),
    });
  return `<svg class="scale-bar" width="${width + 14}mm" height="8mm" viewBox="0 0 ${width + 14} 8" font-size="2.600" fill="var(--ink)">
${blocks}<text x="1" y="7" text-anchor="start">0</text>
<text x="${1 + step}" y="7" text-anchor="middle">${esc(new Intl.NumberFormat(context.locale).format(total / parts / 100))}</text>
<text x="${1 + width}" y="7" text-anchor="middle">${esc(metres(total))}</text></svg>`;
}

const SHEET_CLASS: Record<PaperSize, Record<PlanLayout['orientation'], string>> = {
  a4: { portrait: 'sheet-a4', landscape: 'sheet-a4l' },
  a3: { portrait: 'sheet-a3', landscape: 'sheet-a3l' },
};

const CSS = `
.plan-head{left:10mm;right:10mm;top:10mm;height:17mm;border-bottom:0.3mm solid var(--ink);display:flex;justify-content:space-between;align-items:flex-end;padding-bottom:2.5mm;gap:6mm}
.plan-title{font-size:19pt;line-height:1.15;height:8.5mm;overflow:hidden;width:100%}
.plan-sub{font-size:8.5pt;margin-top:1mm}
.plan-scale{text-align:right;flex:none}
.plan-scale b{display:block;font-weight:400;font-size:17pt;line-height:1.1}
.plan-scale span{font-size:8pt}
.plan-area{left:10mm;top:30mm;display:flex;align-items:center;justify-content:center}
.plan-area svg{display:block;flex:none}
.plan-foot{left:10mm;right:10mm;bottom:10mm;height:12mm;display:flex;justify-content:space-between;align-items:flex-end;font-size:8pt}
.scale-bar{display:block;font-family:'Golos Text'}
.plan-number{fill:var(--ink);font-family:'Golos Text';font-weight:500}
.plan-caption{fill:var(--muted);font-family:'Golos Text'}
.plan-name{fill:var(--ink);font-family:'Golos Text'}
.roster{columns:3;column-gap:7mm}
.roster-table{break-inside:avoid;margin-bottom:4.5mm}
.roster-table h3{font-size:14pt;border-bottom:0.25mm solid var(--rule);margin-bottom:1.5mm;font-weight:400;display:flex;justify-content:space-between;align-items:baseline}
.roster-table h3 small{font-family:'Golos Text';font-size:8pt;color:var(--muted)}
.roster-table li{list-style:none;font-size:9pt;line-height:1.45;overflow-wrap:anywhere}`;

function sheet(
  data: PlanData,
  layout: PlanLayout,
  tile: PlanTile,
  options: PlanOptions,
  context: DocumentContext,
  content: string,
): string {
  const { strings } = context;
  const tiled = layout.tiles.length > 1;
  const index = layout.tiles.indexOf(tile) + 1;
  const width = paperMm(tile.view.width, layout.scale);
  const height = paperMm(tile.view.height, layout.scale);
  const where = tiled
    ? fill(strings.sheet, {
        page: index,
        total: layout.tiles.length,
        row: tile.row,
        column: tile.column,
      })
    : '';
  return `<section class="sheet ${SHEET_CLASS[options.paper][layout.orientation]}" data-scale="${layout.scale}">
<header class="abs plan-head">
  <div style="min-width:0;flex:1"><div class="display plan-title" data-fit="10">${esc(coupleLine(context))}</div>
  <div class="plan-sub muted">${esc(strings.planTitle)} · ${esc(options.subtitle)}</div></div>
  <div class="plan-scale"><b class="display num">1:${layout.scale}</b><span class="muted">${esc(options.paper.toUpperCase())}${where ? ` · ${esc(where)}` : ''}</span></div>
</header>
<div class="abs plan-area" style="width:${layout.area.width}mm;height:${layout.area.height}mm">
  <svg data-role="plan" width="${width}mm" height="${height}mm" viewBox="${tile.view.x} ${tile.view.y} ${tile.view.width} ${tile.view.height}">${content}</svg>
</div>
<footer class="abs plan-foot">${scaleBar(layout.scale, context)}<div class="muted">${esc(strings.planNote)}</div></footer>
</section>`;
}

/** The list of names by table that accompanies a plan with names. */
function roster(data: PlanData, context: DocumentContext, subtitle: string): string {
  const tables = data.elements
    .filter((e) => isTableType(e.type) && data.seats.has(e.id))
    .sort((a, b) => compareTables(a.tableLabel ?? '', b.tableLabel ?? ''));
  if (tables.length === 0) return '';
  const blocks = tables.map((table) => {
    const seated = [...data.seats.get(table.id)!].sort(([a], [b]) => a - b);
    const names = seated
      .map(([, p]) => `<li>${esc(`${p.firstName} ${p.lastName ?? ''}`.trim())}</li>`)
      .join('');
    return `<div class="roster-table"><h3 class="display"><span>${esc(context.strings.table)} ${esc(table.tableLabel ?? '')}</span><small class="num">${seated.length}</small></h3><ul>${names}</ul></div>`;
  });
  return `<section class="flow"><h2 class="display" style="font-size:20pt;font-weight:400">${esc(context.strings.guestsByTable)}</h2>
<div class="muted" style="font-size:8.500pt;margin-bottom:6mm">${esc(coupleLine(context))} · ${esc(subtitle)}</div>
<div class="roster">${blocks.join('')}</div></section>`;
}

export function planDocument(
  data: PlanData,
  options: PlanOptions,
  context: DocumentContext,
): DocumentPart {
  const layout = planLayout(planBox(data), options.paper);
  const names = options.names && layout.scale <= NAMES_UP_TO;
  const content = drawing(data, layout.scale, context, names);
  const sheets = layout.tiles.map((tile) => sheet(data, layout, tile, options, context, content));
  const list = options.names ? roster(data, context, options.subtitle) : '';
  return { css: CSS, html: sheets.join('') + list };
}

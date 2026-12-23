/**
 * The hall plan at a true scale, with a scale bar and, on request, the names: written at the
 * tables where they fit, otherwise as seat numbers with a legend.
 */
import {
  describeElement,
  isTableType,
  toPlan,
  type DrawnElement,
  type PersonName,
  type Primitive,
} from '@wp/core/floor';
import {
  compareTables,
  paperMm,
  PLAN_NAMES_UP_TO,
  placePlanLabels,
  planBox,
  planLabelSizes,
  planLayout,
  printTextWidth,
  scaleBarCm,
  type PaperSize,
  type PlanLabels,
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

/** The legend beside the plan, in millimetres. */
const LEGEND_COLUMN = 45;
const LEGEND_GAP = 4;
const LEGEND_LINE = 3;
const LEGEND_TEXT = 2.4;
/** A table's heading and the space under its list, in lines. */
const LEGEND_HEADING = 2;

const FIXTURE_FILL: Partial<Record<Primitive['kind'] | string, string>> = {
  stage: '#efeee9',
  bar: '#efeee9',
  dance_floor: '#ffffff',
  column: '#8b8473',
};

const fullName = (p: PersonName) => `${p.firstName} ${p.lastName ?? ''}`.trim();

/** Line widths and text sizes are given on paper, so they are turned into plan centimetres. */
function drawing(data: PlanData, scale: PlanScale, placed: PlanLabels): string {
  const cm = (mm: number) => Math.round(((mm * scale) / 10) * 100) / 100;
  const round = (value: number) => Math.round(value * 100) / 100;
  const elements = [...data.elements].sort((a, b) => a.zIndex - b.zIndex);
  const bodies: string[] = [];
  const texts: string[] = [];
  const labels = placed.labels.map((label) => {
    const [x, y] = [round(label.x), round(label.y)];
    return `<text x="${x}" y="${y}" font-size="${label.fontSize}" text-anchor="${label.align}" dominant-baseline="central" transform="rotate(${label.rotation} ${x} ${y})" class="plan-name">${esc(label.text)}</text>`;
  });

  for (const element of elements) {
    const described = describeElement(element);
    const seated = data.seats.get(element.id);
    const numbered = placed.numbered.has(element.id);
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
        case 'chair': {
          const taken = seated?.has(shape.index) ?? false;
          if (taken && numbered) {
            const at = toPlan(element, { x: shape.cx, y: shape.cy });
            texts.push(
              `<text x="${round(at.x)}" y="${round(at.y)}" font-size="${cm(2.1)}" text-anchor="middle" dominant-baseline="central" class="plan-seat">${shape.index + 1}</text>`,
            );
          }
          return `<circle cx="${shape.cx}" cy="${shape.cy}" r="${shape.r - cm(0.1)}" fill="${taken && !numbered ? 'var(--rule)' : '#fff'}" stroke="${taken && numbered ? 'var(--ink)' : 'var(--muted)'}" stroke-width="${cm(0.18)}"/>`;
        }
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

interface TableList {
  id: string;
  label: string;
  people: { seat: number; name: string }[];
}

function tableLists(data: PlanData): TableList[] {
  return data.elements
    .filter((e) => isTableType(e.type) && data.seats.has(e.id))
    .sort((a, b) => compareTables(a.tableLabel ?? '', b.tableLabel ?? ''))
    .map((table) => ({
      id: table.id,
      label: table.tableLabel ?? '',
      people: [...data.seats.get(table.id)!]
        .sort(([a], [b]) => a - b)
        .map(([index, person]) => ({ seat: index + 1, name: fullName(person) })),
    }));
}

const tableBlock = (table: TableList, context: DocumentContext, count: boolean) =>
  `<h3 class="display"><span>${esc(table.label ? `${context.strings.table} ${table.label}` : context.strings.unnamedTable)}</span>${count ? `<small class="num">${table.people.length}</small>` : ''}</h3><ol>${table.people
    .map((p) => `<li><b class="num">${p.seat}</b><span>${esc(p.name)}</span></li>`)
    .join('')}</ol>`;

/**
 * Columns of the legend that fit next to the drawing, or null when they do not all fit. Whole
 * tables only: a list cut between two columns is easy to misread.
 */
function legendColumns(tables: readonly TableList[], spare: number, height: number) {
  const fitting = Math.min(3, Math.floor(spare / (LEGEND_COLUMN + LEGEND_GAP)));
  const lines = Math.floor(height / LEGEND_LINE);
  const columns: TableList[][] = [[]];
  let used = 0;
  for (const table of tables) {
    const own = table.people.reduce(
      (sum, p) => sum + Math.ceil(printTextWidth(p.name, LEGEND_TEXT) / (LEGEND_COLUMN - 5)),
      LEGEND_HEADING,
    );
    if (used + own > lines) {
      columns.push([]);
      used = 0;
    }
    if (own > lines || columns.length > fitting) return null;
    columns.at(-1)!.push(table);
    used += own;
  }
  return fitting > 0 ? columns : null;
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
.plan-seat{fill:var(--ink);font-family:'Golos Text';font-weight:500;font-variant-numeric:tabular-nums}
.plan-legend{right:10mm;top:30mm;display:flex;gap:4mm;justify-content:flex-end}
.legend-column{width:45mm}
.legend-column h3,.roster-table h3{font-weight:400;border-bottom:0.25mm solid var(--rule)}
.legend-column h3{font-size:10pt;line-height:4mm;height:4.5mm;margin-bottom:0.3mm}
.legend-column ol{margin-bottom:1.2mm}
.legend-column li{list-style:none;display:flex;gap:1mm;font-size:2.4mm;line-height:3mm;overflow-wrap:anywhere}
.legend-column li b{flex:none;width:4mm;text-align:right;font-weight:600}
.roster{columns:3;column-gap:7mm}
.roster-table{break-inside:avoid;margin-bottom:4.5mm}
.roster-table h3{font-size:14pt;margin-bottom:1.5mm;display:flex;justify-content:space-between;align-items:baseline}
.roster-table h3 small{font-family:'Golos Text';font-size:8pt;color:var(--muted)}
.roster-table li{list-style:none;display:flex;gap:2mm;font-size:9pt;line-height:1.45;overflow-wrap:anywhere}
.roster-table li b{flex:none;width:4mm;text-align:right;font-weight:500;color:var(--muted)}`;

function sheet(
  data: PlanData,
  layout: PlanLayout,
  tile: PlanTile,
  options: PlanOptions,
  context: DocumentContext,
  content: string,
  side: { legend: TableList[][] | null; note: string | null },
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
  const legendWidth = side.legend ? side.legend.length * (LEGEND_COLUMN + LEGEND_GAP) : 0;
  const legend = side.legend
    ? `<div class="abs plan-legend">${side.legend
        .map(
          (column) =>
            `<div class="legend-column">${column.map((t) => tableBlock(t, context, false)).join('')}</div>`,
        )
        .join('')}</div>`
    : '';
  const note = side.note ? `${esc(side.note)}<br>` : '';
  return `<section class="sheet ${SHEET_CLASS[options.paper][layout.orientation]}" data-scale="${layout.scale}">
<header class="abs plan-head">
  <div style="min-width:0;flex:1"><div class="display plan-title" data-fit="10">${esc(coupleLine(context))}</div>
  <div class="plan-sub muted">${esc(strings.planTitle)} · ${esc(options.subtitle)}</div></div>
  <div class="plan-scale"><b class="display num">1:${layout.scale}</b><span class="muted">${esc(options.paper.toUpperCase())}${where ? ` · ${esc(where)}` : ''}</span></div>
</header>
<div class="abs plan-area" style="width:${layout.area.width - legendWidth}mm;height:${layout.area.height}mm">
  <svg data-role="plan" width="${width}mm" height="${height}mm" viewBox="${tile.view.x} ${tile.view.y} ${tile.view.width} ${tile.view.height}">${content}</svg>
</div>${legend}
<footer class="abs plan-foot">${scaleBar(layout.scale, context)}<div class="muted" style="text-align:right">${note}${esc(strings.planNote)}</div></footer>
</section>`;
}

/** The list of names by table that accompanies a plan with names. */
function roster(tables: TableList[], context: DocumentContext, subtitle: string): string {
  if (tables.length === 0) return '';
  const blocks = tables.map(
    (table) => `<div class="roster-table">${tableBlock(table, context, true)}</div>`,
  );
  return `<section class="flow"><h2 class="display" style="font-size:20pt;font-weight:400">${esc(context.strings.guestsByTable)}</h2>
<div class="muted" style="font-size:8.500pt;margin-bottom:6mm">${esc(coupleLine(context))} · ${esc(subtitle)}</div>
<div class="roster">${blocks.join('')}</div></section>`;
}

export function planDocument(
  data: PlanData,
  options: PlanOptions,
  context: DocumentContext,
): DocumentPart {
  const box = planBox(data);
  const layout = planLayout(box, options.paper);
  const placed: PlanLabels =
    options.names && layout.scale <= PLAN_NAMES_UP_TO
      ? placePlanLabels(data.elements, data.seats, {
          hall: data,
          ...planLabelSizes(layout.scale),
        })
      : { labels: [], numbered: new Set() };
  const content = drawing(data, layout.scale, placed);
  const tables = options.names ? tableLists(data) : [];
  const numbered = tables.filter((t) => placed.numbered.has(t.id));
  const legend =
    numbered.length > 0 && layout.tiles.length === 1
      ? legendColumns(
          numbered,
          layout.area.width - paperMm(box.width, layout.scale),
          layout.area.height,
        )
      : null;
  const note =
    numbered.length === 0
      ? null
      : legend
        ? context.strings.seatNumbersBeside
        : context.strings.seatNumbersBelow;
  const sheets = layout.tiles.map((tile) =>
    sheet(data, layout, tile, options, context, content, { legend, note }),
  );
  return { css: CSS, html: sheets.join('') + roster(tables, context, options.subtitle) };
}

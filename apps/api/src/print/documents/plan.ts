/**
 * The hall plan at a true scale, with a scale bar and, on request, the guests: their names at
 * the seats when every one fits, otherwise a number at every seat and a legend of all tables,
 * beside the drawing or on its own pages.
 */
import {
  describeElement,
  hallShape,
  isTableType,
  toPlan,
  type DrawnElement,
  type HallPart,
  type PersonName,
  type Primitive,
} from '@wp/core/floor';
import {
  compareTables,
  fitTableLabel,
  paperMm,
  PLAN_MIN_TEXT_PT,
  placePlanLabels,
  planBox,
  planLabelSizes,
  planLayout,
  planTextCm,
  printTextWidth,
  scaleBarCm,
  tableLabelRoom,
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
  parts: readonly HallPart[];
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
const LEGEND_COLUMN = 46;
const LEGEND_GAP = 5;
const LEGEND_LINE = 3.1;
const LEGEND_TEXT = 2.4;
/** A table's heading with its rule, and the air under its list. */
const LEGEND_HEADING = 8.4;

/** Product neutrals only — not invitation stock. Matches tokens surface-sunken, table and control. */
const FIXTURE_FILL: Partial<Record<Primitive['kind'] | string, string>> = {
  stage: '#dce7ed',
  bar: '#dce7ed',
  dance_floor: '#ffffff',
  column: '#647a86',
};

const fullName = (p: PersonName) => `${p.firstName} ${p.lastName ?? ''}`.trim();

/** Line widths and text sizes are given on paper, so they are turned into plan centimetres. */
function drawing(data: PlanData, scale: PlanScale, placed: PlanLabels | null): string {
  const cm = (mm: number) => Math.round(((mm * scale) / 10) * 100) / 100;
  const round = (value: number) => Math.round(value * 100) / 100;
  const pt = (points: number) => round(planTextCm(points, scale));
  // Chairs at 1:200 are two millimetres wide: the number takes the smallest size there.
  const seatText = pt(scale === 200 ? PLAN_MIN_TEXT_PT : PLAN_MIN_TEXT_PT + 1);
  const numbers = placed?.mode === 'numbers';
  const elements = [...data.elements].sort((a, b) => a.zIndex - b.zIndex);
  const bodies: string[] = [];
  const texts: string[] = [];
  const labels = (placed?.labels ?? []).map((label) => {
    const [x, y] = [round(label.x), round(label.y)];
    return `<text x="${x}" y="${y}" font-size="${round(label.fontSize)}" text-anchor="${label.align}" dominant-baseline="central" transform="rotate(${label.rotation} ${x} ${y})" class="plan-name">${esc(label.text)}</text>`;
  });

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
        case 'chair': {
          const taken = seated?.has(shape.index) ?? false;
          if (numbers) {
            const at = toPlan(element, { x: shape.cx, y: shape.cy });
            texts.push(
              `<text x="${round(at.x)}" y="${round(at.y)}" font-size="${seatText}" text-anchor="middle" dominant-baseline="central" class="plan-seat${taken ? '' : ' free'}">${shape.index + 1}</text>`,
            );
          }
          // At 1:200 a chair is smaller than its number: the number stands for the chair.
          if (numbers && scale === 200) return '';
          return `<circle cx="${shape.cx}" cy="${shape.cy}" r="${shape.r - cm(0.1)}" fill="${taken && !numbers ? 'var(--rule)' : '#fff'}" stroke="${taken && numbers ? 'var(--ink)' : 'var(--muted)'}" stroke-width="${cm(0.18)}"/>`;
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
      if (table) {
        const { lines, fontSize } = fitTableLabel(shape.text, tableLabelRoom(element), {
          max: cm(5.6),
          min: pt(PLAN_MIN_TEXT_PT),
        });
        lines.forEach((line, i) => {
          const y = round(at.y + (i - (lines.length - 1) / 2) * fontSize);
          texts.push(
            `<text x="${round(at.x)}" y="${y}" font-size="${round(fontSize)}" text-anchor="middle" dominant-baseline="central" class="plan-number">${esc(line)}</text>`,
          );
        });
        continue;
      }
      // A caption may not be taller than what it stands on.
      const size = Math.min(cm(3), Math.min(element.w, element.h) * 0.5);
      texts.push(
        `<text x="${at.x}" y="${at.y}" font-size="${size}" text-anchor="middle" dominant-baseline="central" class="plan-caption">${esc(shape.text)}</text>`,
      );
    }
  }

  const outline = hallShape(data)
    .outline.map((p) => `${p.x} ${p.y}`)
    .join(' L ');
  const wall = `<path d="M ${outline} Z" fill="none" stroke="var(--ink)" stroke-width="${cm(0.6)}" data-role="wall"/>`;
  return `${wall}${bodies.join('')}${labels.join('')}${texts.join('')}`;
}

interface TableList {
  id: string;
  label: string;
  people: { seat: number; name: string }[];
}

/** Tables in the order of their numbers; `all` keeps those nobody sits at. */
function tableLists(data: PlanData, all: boolean): TableList[] {
  return data.elements
    .filter((e) => isTableType(e.type) && (all || data.seats.has(e.id)))
    .sort((a, b) => compareTables(a.tableLabel ?? '', b.tableLabel ?? ''))
    .map((table) => ({
      id: table.id,
      label: table.tableLabel ?? '',
      people: [...(data.seats.get(table.id) ?? [])]
        .sort(([a], [b]) => a - b)
        .map(([index, person]) => ({ seat: index + 1, name: fullName(person) })),
    }));
}

const tableBlock = (table: TableList, context: DocumentContext, count: boolean) => {
  const title = table.label
    ? `${context.strings.table} ${table.label}`
    : context.strings.unnamedTable;
  const people = table.people
    .map((p) => `<li><b class="num">${p.seat}</b><span>${esc(p.name)}</span></li>`)
    .join('');
  return `<h3 class="display"><span>${esc(title)}</span>${count && people ? `<small class="num">${table.people.length}</small>` : ''}</h3>${people ? `<ol>${people}</ol>` : `<p class="table-empty">${esc(context.strings.emptyTable)}</p>`}`;
};

/** How many lines a name takes in a legend column, breaking between words as the page does. */
function legendLines(name: string): number {
  const room = LEGEND_COLUMN - 6;
  let lines = 1;
  let used = 0;
  for (const word of name.split(' ')) {
    const width = printTextWidth(word, LEGEND_TEXT);
    const next = used ? used + printTextWidth(' ', LEGEND_TEXT) + width : width;
    if (next <= room) used = next;
    else {
      lines += (used ? 1 : 0) + Math.floor(width / room);
      used = width % room;
    }
  }
  return lines;
}

/**
 * Columns of the legend that fit next to the drawing, or null when they do not all fit. Whole
 * tables only: a list cut between two columns is easy to misread.
 */
function legendColumns(tables: readonly TableList[], spare: number, height: number) {
  const fitting = Math.min(3, Math.floor(spare / (LEGEND_COLUMN + LEGEND_GAP)));
  const columns: TableList[][] = [[]];
  let used = 0;
  for (const table of tables) {
    const lines = table.people.reduce((sum, p) => sum + legendLines(p.name), 0);
    const own = LEGEND_HEADING + Math.max(1, lines) * LEGEND_LINE;
    if (used + own > height) {
      columns.push([]);
      used = 0;
    }
    if (own > height || columns.length > fitting) return null;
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
.numbered .plan-foot{bottom:4mm}
.scale-bar{display:block;font-family:'Golos Text'}
.plan-number{fill:var(--ink);font-family:'Golos Text';font-weight:500}
.plan-caption{fill:var(--muted);font-family:'Golos Text'}
.plan-name{fill:var(--ink);font-family:'Golos Text'}
.plan-seat{fill:var(--ink);font-family:'Golos Text';font-weight:600;font-variant-numeric:tabular-nums}
.plan-seat.free{fill:var(--muted);font-weight:400}
.plan-legend{right:10mm;top:30mm;display:flex;gap:5mm;justify-content:flex-end}
.legend-column{width:46mm}
.legend-column h3,.roster-table h3{font-weight:400}
.legend-column h3{font-size:11pt;line-height:4.6mm;height:5.4mm;border-bottom:0.25mm solid var(--ink);margin-bottom:1mm;white-space:nowrap}
.legend-column ol,.legend-column .table-empty{margin-bottom:2mm}
.legend-column li{list-style:none;display:flex;gap:2mm;font-size:2.4mm;line-height:3.1mm;overflow-wrap:anywhere}
.legend-column li b{flex:none;width:4mm;white-space:nowrap;text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
.table-empty{font-size:2.4mm;line-height:3.1mm;color:var(--muted)}
.roster{columns:3;column-gap:7mm}
.roster-table{break-inside:avoid;margin-bottom:4.5mm}
.roster-table h3{font-size:14pt;margin-bottom:1.5mm;border-bottom:0.25mm solid var(--ink);display:flex;justify-content:space-between;align-items:baseline}
.roster-table h3 small{font-family:'Golos Text';font-size:8pt;color:var(--muted)}
.roster-table li{list-style:none;display:flex;gap:2mm;font-size:9pt;line-height:1.45;overflow-wrap:anywhere}
.roster-table li b{flex:none;width:5mm;white-space:nowrap;text-align:right;font-weight:600;font-variant-numeric:tabular-nums}
.roster-table .table-empty{font-size:9pt}`;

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

/** The list of names by table: the companion of a plan with names, or its legend. */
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
  const placed = options.names
    ? placePlanLabels(data.elements, data.seats, { hall: data, ...planLabelSizes(layout.scale) })
    : null;
  const content = drawing(data, layout.scale, placed);
  const numbers = placed?.mode === 'numbers' && data.seats.size > 0;
  const tables = options.names ? tableLists(data, numbers) : [];
  const legend =
    numbers && layout.tiles.length === 1
      ? legendColumns(
          tables,
          layout.area.width - paperMm(box.width, layout.scale),
          layout.area.height,
        )
      : null;
  const note = numbers
    ? legend
      ? context.strings.seatNumbersBeside
      : context.strings.seatNumbersBelow
    : null;
  const sheets = layout.tiles.map((tile) =>
    sheet(data, layout, tile, options, context, content, { legend, note }),
  );
  // Beside the drawing the legend is complete, and a second copy would only be more paper.
  const pages = legend ? '' : roster(tables, context, options.subtitle);
  return { css: CSS, html: sheets.join('') + pages };
}

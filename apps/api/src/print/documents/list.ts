/** The list at the entrance: find your name, read your table from two steps away. */
import {
  entranceList,
  paginateList,
  printTextWidth,
  type ListGuest,
  type ListRow,
} from '@wp/core/print';
import { coupleLine, esc, sprig, type DocumentContext, type DocumentPart } from '../html.js';

/** Rows of 7.4 mm in the 236 mm under the header. */
const PER_COLUMN = 32;

/** Millimetres: the column, the gaps of a row, its shortest run of dots, its narrowest number. */
const COLUMN = 86;
const GAPS = 4;
const DOTS = 3;
const NUMBER = 9;
/** A name never prints smaller: it is read standing. */
const NAME_MIN_PT = 11;
const mm = (points: number) => (points * 25.4) / 72;

/** A wrapped name takes a row and a half. */
const TWO_LINES = 1.5;

const CSS = `
.list-head{left:14mm;right:14mm;top:12mm;height:31mm;text-align:center;border-bottom:0.35mm solid var(--ink)}
.list-head h1{font-size:28pt;font-weight:inherit;line-height:1.2;height:13mm;overflow:hidden}
.list-head p{font-size:8pt;margin-top:2mm}
.list-page{position:absolute;right:14mm;bottom:8mm;font-size:8pt}
.numbered .list-page{display:none}
.list-column{position:absolute;top:49mm;width:${COLUMN}mm}
.list-row{height:7.4mm;display:flex;align-items:baseline;gap:${GAPS / 2}mm;overflow:hidden}
.list-row.two{height:${7.4 * TWO_LINES}mm}
.list-name{font-size:12.5pt;line-height:7.4mm;height:7.4mm;overflow:hidden;min-width:0;flex:none;width:max-content}
.list-name.two{font-size:${NAME_MIN_PT}pt;line-height:4.8mm;height:${7.4 * TWO_LINES - 1}mm;white-space:normal;overflow-wrap:anywhere}
.list-dots{flex:1 0 ${DOTS}mm;border-bottom:0.3mm dotted var(--rule)}
.list-table{font-size:15pt;font-weight:600;min-width:${NUMBER}mm;text-align:right;line-height:7.4mm;flex:none}
.list-letter{font-size:17pt;line-height:7.4mm;height:7.4mm;color:var(--accent);border-bottom:0.25mm solid var(--rule)}`;

const tableText = (table: string | null) => table ?? '—';

/** Millimetres left for the name beside this table number. */
const nameRoom = (table: string | null) =>
  COLUMN - GAPS - DOTS - Math.max(NUMBER, printTextWidth(tableText(table), mm(15)));

/** The most the text face sets of the estimated width. */
const TEXT_FACE_WIDTH = 0.95;

/** Whether the name is too long for one line even at its smallest size. Errs towards two lines. */
const wraps = (item: ListRow) =>
  item.kind === 'guest' &&
  printTextWidth(item.name, mm(NAME_MIN_PT)) * TEXT_FACE_WIDTH > nameRoom(item.table);

function row(item: ListRow): string {
  if (item.kind === 'letter') return `<div class="list-letter display">${esc(item.letter)}</div>`;
  const two = wraps(item) ? ' two' : '';
  const room = Math.floor(nameRoom(item.table) * 10) / 10;
  const fit = two ? '' : ` data-fit="${NAME_MIN_PT} ${NAME_MIN_PT}"`;
  return `<div class="list-row${two}"><span class="list-name${two}" style="${two ? 'width' : 'max-width'}:${room}mm"${fit}>${esc(item.name)}</span><span class="list-dots"></span><span class="list-table num">${esc(tableText(item.table))}</span></div>`;
}

export function listDocument(
  guests: readonly ListGuest[],
  subtitle: string,
  context: DocumentContext,
): DocumentPart {
  const rows = entranceList(guests, context.locale);
  const pages = paginateList(rows, PER_COLUMN, 2, (item) => (wraps(item) ? TWO_LINES : 1));
  if (pages.length === 0) pages.push([]);
  const html = pages
    .map(
      (columns, page) => `<section class="sheet sheet-a4">
<header class="abs list-head"><h1 class="display" data-fit="14">${esc(context.strings.listTitle)}</h1>
<p class="caps muted">${esc(coupleLine(context))} · ${esc(subtitle)}</p>
<div style="margin-top:1.500mm">${sprig(36)}</div></header>
${columns.map((column, i) => `<div class="list-column" style="left:${14 + i * 96}mm">${column.map(row).join('')}</div>`).join('')}
<div class="list-page muted num">${page + 1} / ${pages.length}</div>
</section>`,
    )
    .join('');
  return { css: CSS, html };
}

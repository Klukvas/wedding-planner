/** The list at the entrance: find your name, read your table from two steps away. */
import { paginateList, entranceList, type ListGuest, type ListRow } from '@wp/core/print';
import { coupleLine, esc, sprig, type DocumentContext, type DocumentPart } from '../html.js';

/** Rows of 7.4 mm in the 236 mm under the header. */
const PER_COLUMN = 32;

const CSS = `
.list-head{left:14mm;right:14mm;top:12mm;height:31mm;text-align:center;border-bottom:0.35mm solid var(--ink)}
.list-head h1{font-size:28pt;font-weight:inherit;line-height:1.2;height:13mm;overflow:hidden}
.list-head p{font-size:8pt;margin-top:2mm}
.list-page{position:absolute;right:14mm;bottom:8mm;font-size:8pt}
.list-column{position:absolute;top:49mm;width:86mm}
.list-row{height:7.4mm;display:flex;align-items:baseline;gap:2mm;overflow:hidden}
.list-name{font-size:12.5pt;line-height:7.4mm;height:7.4mm;overflow:hidden;min-width:0;flex:0 1 auto;max-width:72mm;width:max-content}
.list-name.long{font-size:9.2pt;line-height:3.6mm;width:auto;max-width:72mm}
.list-row.long{align-items:center}
.list-row.long .list-dots{height:0;margin-top:2mm}
.list-dots{flex:1 0 3mm;border-bottom:0.3mm dotted var(--rule)}
.list-table{font-size:15pt;font-weight:600;min-width:9mm;text-align:right;line-height:7.4mm;flex:none}
.list-letter{font-size:17pt;line-height:7.4mm;height:7.4mm;color:var(--accent);border-bottom:0.25mm solid var(--rule)}`;

/** A name longer than this takes two lines of its row rather than shrinking out of reading. */
const ONE_LINE = 30;

function row(item: ListRow): string {
  if (item.kind === 'letter') return `<div class="list-letter display">${esc(item.letter)}</div>`;
  const long = [...item.name].length > ONE_LINE;
  return `<div class="list-row${long ? ' long' : ''}"><span class="list-name${long ? ' long' : ''}" data-fit="${long ? '7 wrap' : '9'}">${esc(item.name)}</span><span class="list-dots"></span><span class="list-table num">${item.table === null ? '—' : esc(item.table)}</span></div>`;
}

export function listDocument(
  guests: readonly ListGuest[],
  subtitle: string,
  context: DocumentContext,
): DocumentPart {
  const pages = paginateList(entranceList(guests, context.locale), PER_COLUMN);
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

/** The kitchen summary of one event: what to cook, for which table, and what to watch for. */
import type { KitchenSummary, KitchenTable } from '@wp/core/print';
import { coupleLine, esc, type DocumentContext, type DocumentPart } from '../html.js';
import { fill } from '../strings.js';

export interface KitchenEvent {
  subtitle: string;
  summary: KitchenSummary;
  /** Whether allergy notes are part of this document. */
  dietary: boolean;
}

const CSS = `
.kitchen h1{font-size:24pt;font-weight:inherit;line-height:1.15}
.kitchen .lead{font-size:9pt;margin-top:1mm}
.kitchen h2{font-size:13pt;font-weight:600;margin:7mm 0 2mm;break-after:avoid}
.kitchen .warning{margin-top:3mm;font-size:8pt;border:0.3mm solid var(--ink);padding:1.5mm 3mm;display:inline-block}
.stats{display:flex;border-top:0.35mm solid var(--ink);border-bottom:0.25mm solid var(--rule);margin-top:5mm}
.stats div{flex:1;padding:2.5mm 0}
.stats b{display:block;font-size:20pt;font-weight:500;line-height:1.1}
.stats span{font-size:7.5pt;color:var(--muted)}
.kitchen table{width:100%;border-collapse:collapse;font-size:10pt}
.kitchen thead{display:table-header-group}
.kitchen tr{break-inside:avoid}
.kitchen th{font-size:8pt;font-weight:500;text-align:left;border-bottom:0.3mm solid var(--ink);padding:1.2mm 1.5mm;vertical-align:bottom}
.kitchen td{border-bottom:0.2mm solid var(--rule);padding:1.6mm 1.5mm;vertical-align:top;overflow-wrap:anywhere}
.kitchen th.n,.kitchen td.n{text-align:center}
.kitchen td.zero{color:var(--rule)}
.kitchen tr.sum td{font-weight:600;border-top:0.3mm solid var(--ink);border-bottom:none}
.tag{font-size:7.5pt;border:0.2mm solid var(--rule);border-radius:1mm;padding:0 1.2mm;margin-left:2mm;white-space:nowrap}
.allergy{display:grid;grid-template-columns:24mm 1fr;border-bottom:0.2mm solid var(--rule);padding:2mm 0;break-inside:avoid;font-size:10pt}
.allergy b{font-weight:600}
.allergy li{list-style:none;overflow-wrap:anywhere}
.allergy small{color:var(--muted);font-size:8.5pt}`;

function tableName({ table, tableId }: KitchenTable, { strings }: DocumentContext): string {
  if (table !== null) return `${strings.table} ${table}`;
  return tableId === null ? strings.noTable : strings.unnamedTable;
}

const cell = (value: number) => `<td class="n num${value ? '' : ' zero'}">${value || '·'}</td>`;

function dishTables(summary: KitchenSummary, context: DocumentContext): string {
  const { strings } = context;
  const tag = (child: boolean) =>
    child ? `<span class="tag">${esc(strings.childMenu)}</span>` : '';
  const dishes = summary.dishes
    .map(
      (d) =>
        `<tr><td>${esc(d.label)}${tag(d.isChildMenu)}</td><td class="n num">${d.count}</td></tr>`,
    )
    .join('');
  const none = summary.noDish
    ? `<tr><td class="muted">${esc(strings.noDish)}</td><td class="n num">${summary.noDish}</td></tr>`
    : '';
  const totals = `<h2>${esc(strings.dishes)}</h2><table><thead><tr><th>${esc(strings.dish)}</th><th class="n" style="width:24mm">${esc(strings.total)}</th></tr></thead><tbody>${dishes}${none}</tbody></table>`;

  // Numbered columns keep the matrix narrow however long the dish names are.
  const head = summary.dishes.map((_, i) => `<th class="n">${i + 1}</th>`).join('');
  const tail = (confirmed: number, pending: number) =>
    `${cell(confirmed)}${cell(pending)}<td class="n num"><b>${confirmed + pending}</b></td>`;
  const rows = summary.tables
    .map(
      (t) =>
        `<tr><td>${esc(tableName(t, context))}</td>${summary.dishes.map((d) => cell(t.dishes[d.id] ?? 0)).join('')}${cell(t.noDish)}${cell(t.children)}${tail(t.guests, t.pending)}</tr>`,
    )
    .join('');
  const sum = `<tr class="sum"><td>${esc(strings.total)}</td>${summary.dishes.map((d) => cell(d.count)).join('')}${cell(summary.noDish)}${cell(summary.attending - summary.ages.adult)}${tail(summary.attending, summary.pending)}</tr>`;
  const legend = summary.dishes.map((d, i) => `${i + 1}. ${esc(d.label)}`).join(' · ');
  return `${totals}<h2>${esc(strings.byTable)}</h2>
<p class="muted" style="font-size:8pt;margin-bottom:2mm">${legend}${legend ? ' · ' : ''}— ${esc(strings.noDish)}</p>
<table><thead><tr><th>${esc(strings.table)}</th>${head}<th class="n">—</th><th class="n">0–17</th><th class="n">${esc(strings.attending)}</th><th class="n">${esc(strings.pending)}</th><th class="n">${esc(strings.total)}</th></tr></thead>
<tbody>${rows}${sum}</tbody></table>`;
}

function allergies(summary: KitchenSummary, context: DocumentContext): string {
  const { strings } = context;
  const rows = summary.tables
    .filter((t) => t.allergies.length > 0)
    .map((t) => {
      const notes = t.allergies
        .map((a) => {
          const who = a.people
            .map((p) =>
              p.seat === null ? p.name : `${p.name}, ${fill(strings.seat, { seat: p.seat + 1 })}`,
            )
            .join('; ');
          return `<li>${esc(a.text)} <span class="num">×${a.count}</span>${who ? ` <small>— ${esc(who)}</small>` : ''}</li>`;
        })
        .join('');
      return `<div class="allergy"><b>${esc(tableName(t, context))}</b><ul>${notes}</ul></div>`;
    })
    .join('');
  return `<h2>${esc(strings.allergies)}</h2>${rows || `<p class="muted">${esc(strings.noAllergies)}</p>`}`;
}

export function kitchenDocument(
  events: readonly KitchenEvent[],
  context: DocumentContext,
): DocumentPart {
  const { strings } = context;
  const html = events
    .map(({ subtitle, summary, dietary }) => {
      const stats = [
        [strings.attending, summary.attending],
        [strings.adults, summary.ages.adult],
        [strings.teens, summary.ages.teen],
        [strings.children, summary.ages.child],
        [strings.infants, summary.ages.infant],
        [strings.childMenus, summary.childMenus],
        [strings.pending, summary.pending],
      ] as const;
      return `<section class="flow kitchen">
<h1 class="display">${esc(strings.kitchenTitle)}</h1>
<p class="lead muted">${esc(coupleLine(context))} · ${esc(subtitle)}</p>
${dietary ? `<p class="warning">${esc(strings.sensitive)}</p>` : ''}
<div class="stats">${stats.map(([label, value]) => `<div><b class="num">${value}</b><span>${esc(label)}</span></div>`).join('')}</div>
${dietary ? allergies(summary, context) : ''}
${dishTables(summary, context)}
</section>`;
    })
    .join('');
  return { css: CSS, html };
}

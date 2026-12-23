/** One card per table, four to an A4 sheet, with the QR code of "find your table". */
import type { CardFrame } from '@wp/core/print';
import { fontStack } from '../fonts.js';
import {
  coupleLine,
  cropMarks,
  esc,
  sprig,
  type DocumentContext,
  type DocumentPart,
} from '../html.js';

export interface TableCard {
  label: string;
  /** Names in seat order; empty when the cards carry none. */
  names: string[];
}

export interface TableCardOptions {
  /** SVG markup of the QR code, or null when the finder is switched off. */
  qr: string | null;
  date: string;
}

const WIDTH = 95;
const HEIGHT = 135;
const LEFT = 10;
const TOP = 13.5;
const PER_PAGE = 4;

/** The decorative frame that sets the templates apart; 85 × 125 mm inside the trim. */
function frame(kind: CardFrame): string {
  const rect = (inset: number, width: number) =>
    `<rect x="${inset}" y="${inset}" width="${WIDTH - 2 * inset}" height="${HEIGHT - 2 * inset}" stroke-width="${width}"/>`;
  const shapes: Record<CardFrame, string> = {
    double: rect(5, 0.45) + rect(6.4, 0.18),
    single: rect(5.5, 0.3),
    rules: `<path d="M7 5.5H88M7 130H88" stroke-width="0.9"/><path d="M7 7.3H88M7 128.2H88" stroke-width="0.2"/>`,
    arch: `<path d="M7 130V46C7 23.6 25.1 6 47.5 6S88 23.6 88 46V130Z" stroke-width="0.45"/><path d="M8.6 128.4V46C8.6 24.5 26 7.6 47.5 7.6S86.4 24.5 86.4 46V128.4Z" stroke-width="0.18"/>`,
  };
  return `<svg class="abs" style="left:0;top:0" width="${WIDTH}mm" height="${HEIGHT}mm" viewBox="0 0 ${WIDTH} ${HEIGHT}" fill="none" stroke="var(--accent)">${shapes[kind]}</svg>`;
}

const CSS = `
.card{position:absolute;width:95mm;height:135mm;text-align:center;overflow:hidden}
.card-inner{position:absolute;left:11mm;right:11mm;top:12mm;bottom:10mm;display:flex;flex-direction:column;align-items:center}
.card-kicker{font-size:9pt;margin-top:3mm;padding-left:.3em;letter-spacing:.3em}
.card-number{width:73mm;overflow:hidden;line-height:1.05;display:flex;justify-content:center;align-items:center;flex:none}
.card-names{width:73mm;flex:1;min-height:0;overflow:hidden;margin-top:2.5mm;font-size:11pt;line-height:1.5}
.card-names.two{columns:2;column-gap:4mm;column-fill:balance;font-size:10pt}
.card-names div{break-inside:avoid;line-height:1.25;padding:.04em 0;text-wrap:balance}
.card-foot{flex:none;width:100%;margin-top:3.5mm}
.card-couple{width:73mm;height:8mm;line-height:7.5mm;overflow:hidden;font-size:13pt}
/* Scanned standing up from a chair: much under 24mm a phone struggles. */
.card-qr{width:24mm;height:24mm;margin:1.5mm auto 0}
.card-qr svg{display:block;width:100%;height:100%}
.named .card-inner{top:9.5mm;bottom:8.5mm}
.named .card-kicker{margin-top:1mm}
.card-find{font-size:6.8pt;margin-top:1.2mm;letter-spacing:.18em;text-transform:uppercase}`;

function card(
  table: TableCard,
  at: number,
  options: TableCardOptions,
  context: DocumentContext,
): string {
  const { strings, theme } = context;
  const named = table.names.length > 0;
  const long = [...table.label].length;
  // Digits stand in the display face; the size steps down for labels such as "VIP 2".
  const size = long <= 2 ? (named ? 46 : 118) : long <= 4 ? (named ? 34 : 70) : named ? 24 : 40;
  const height = named ? 16 : 54;
  const names = named
    ? `<div class="card-names serif${table.names.length > 10 ? ' two' : ''}" data-fit="6 wrap">${table.names.map((n) => `<div>${esc(n)}</div>`).join('')}</div>`
    : '<div style="flex:1"></div>';
  const script = fontStack(theme.display).script;
  const foot = options.qr
    ? `<div class="card-qr">${options.qr}</div><div class="card-find muted">${esc(strings.findTable)}</div>`
    : `<div class="card-find muted">${esc(options.date)}</div>`;
  const column = at % 2;
  const row = Math.floor(at / 2);
  return `<article class="card${named ? ' named' : ''}" style="left:${LEFT + column * WIDTH}mm;top:${TOP + row * HEIGHT}mm">
${frame(theme.frame)}
<div class="card-inner">
  <div class="card-kicker caps accent"${theme.frame === 'arch' ? ' style="margin-top:9mm"' : ''}>${esc(strings.table)}</div>
  <div class="card-number display" style="font-size:${size}pt;height:${height}mm" data-fit="18">${esc(table.label)}</div>
  ${sprig(named ? 26 : 40)}
  ${names}
  <div class="card-foot">
    <div class="card-couple display" style="font-size:${script ? 17 : 13}pt" data-fit="8">${esc(coupleLine(context))}</div>
    ${foot}
  </div>
</div></article>`;
}

export function tableCardsDocument(
  tables: readonly TableCard[],
  options: TableCardOptions,
  context: DocumentContext,
): DocumentPart {
  const pages: string[] = [];
  for (let i = 0; i < tables.length; i += PER_PAGE) {
    const cards = tables.slice(i, i + PER_PAGE).map((t, at) => card(t, at, options, context));
    pages.push(
      `<section class="sheet sheet-a4">${cropMarks(
        [LEFT, LEFT + WIDTH, LEFT + 2 * WIDTH],
        [TOP, TOP + HEIGHT, TOP + 2 * HEIGHT],
      )}${cards.join('')}</section>`,
    );
  }
  return { css: CSS, html: pages.join('') };
}

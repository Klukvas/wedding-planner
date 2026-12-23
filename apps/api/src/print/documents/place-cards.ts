/** Folded name cards, six to an A4 sheet: the name reads from both sides of the table. */
import { fontStack } from '../fonts.js';
import { cropMarks, esc, type DocumentContext, type DocumentPart } from '../html.js';
import { fill } from '../strings.js';

export interface PlaceCard {
  firstName: string;
  lastName: string;
  /** null at a table nobody numbered: the card then carries the name alone. */
  table: string | null;
}

const SIZE = 90;
const HALF = 45;
const LEFT = 15;
const TOP = 13.5;
const COLUMNS = 2;
const ROWS = 3;

const CSS = `
.place{position:absolute;width:90mm;height:90mm;text-align:center}
.place-half{position:absolute;left:0;width:90mm;height:45mm}
.place-half.back{top:0;transform:rotate(180deg)}
.place-half.front{top:45mm}
.place-frame{position:absolute;inset:3.5mm;border:0.2mm solid var(--rule)}
.place-name{position:absolute;left:8mm;width:74mm;top:7mm;height:23mm;overflow:hidden;display:flex;flex-direction:column;justify-content:center;line-height:1.14}
.place-name span{display:block}
.place-table{position:absolute;left:8mm;right:8mm;bottom:6.5mm;font-size:7.5pt;letter-spacing:.24em;text-transform:uppercase}
.place-table::before{content:'';display:block;width:9mm;margin:0 auto 1.8mm;border-top:0.25mm solid var(--accent)}`;

/** Long names stand on two lines from the start, instead of being set tiny on one. */
const ONE_LINE = 19;

function half(card: PlaceCard, side: 'front' | 'back', context: DocumentContext): string {
  const { theme, strings } = context;
  const script = fontStack(theme.display).script;
  const full = `${card.firstName} ${card.lastName}`.trim();
  const lines =
    [...full].length > ONE_LINE && card.lastName ? [card.firstName, card.lastName] : [full];
  const size = lines.length === 1 ? (script ? 28 : 23) : script ? 25 : 19;
  return `<div class="place-half ${side}"><div class="place-frame"></div>
<div class="place-name display" style="font-size:${size}pt" data-fit="11 ${script ? 21 : 14}">${lines.map((l) => `<span>${esc(l)}</span>`).join('')}</div>
${card.table === null ? '' : `<div class="place-table accent">${esc(fill(strings.tableShort, { table: card.table }))}</div>`}</div>`;
}

export function placeCardsDocument(
  cards: readonly PlaceCard[],
  context: DocumentContext,
): DocumentPart {
  const perPage = COLUMNS * ROWS;
  const xs = Array.from({ length: COLUMNS + 1 }, (_, i) => LEFT + i * SIZE);
  const ys = Array.from({ length: ROWS + 1 }, (_, i) => TOP + i * SIZE);
  const folds = Array.from({ length: ROWS }, (_, i) => TOP + i * SIZE + HALF);
  const pages: string[] = [];
  for (let i = 0; i < cards.length; i += perPage) {
    const html = cards.slice(i, i + perPage).map((card, at) => {
      const left = LEFT + (at % COLUMNS) * SIZE;
      const top = TOP + Math.floor(at / COLUMNS) * SIZE;
      return `<article class="place" style="left:${left}mm;top:${top}mm">${half(card, 'back', context)}${half(card, 'front', context)}</article>`;
    });
    pages.push(
      `<section class="sheet sheet-a4">${cropMarks(xs, ys, folds)}${html.join('')}</section>`,
    );
  }
  return { css: CSS, html: pages.join('') };
}

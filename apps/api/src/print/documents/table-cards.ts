/** One card per table, four to an A4 sheet, with the QR code of "find your table". */
import { printTextWidth, type CardFrame } from '@wp/core/print';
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
const ONE_COLUMN = 6;
const NAME_MIN_PT = 8;
/** At the smallest size, in millimetres: a line of a name, and the space that ends the name. */
const NAME_LINE = 3.25;
const NAME_GAP = 1.3;

/** The room for names on a crowded card, in millimetres: its height, one column or two. */
interface Room {
  height: number;
  full: number;
  half: number;
}
const ROOM: Room = { height: 63, full: 75, half: 35.5 };
/** The arch starts lower and is narrower where the names begin. */
const ARCH_ROOM: Room = { height: 57, full: 69, half: 32.5 };
/** Names taller than this take the room of the card's decoration. */
const CROWDED_HEIGHT = 32;

const nameSize = (NAME_MIN_PT * 25.4) / 72;

const words = (name: string) => name.match(/[^ -]+[ -]?/g) ?? [];

/** Lines a name takes in a column at the smallest size; breaks after spaces and hyphens. */
function nameLines(name: string, column: number): number {
  let lines = 1;
  let used = 0;
  for (const part of words(name)) {
    const width = printTextWidth(part, nameSize);
    if (used > 0 && used + width > column) {
      lines += 1;
      used = 0;
    }
    lines += Math.floor(width / column);
    used += width % column;
  }
  return lines;
}

/** A word that does not fit half a card takes the whole width rather than being broken. */
const columnsOf = (names: readonly string[], room: Room): 1 | 2 =>
  names.length <= ONE_COLUMN ||
  names.some((name) => words(name).some((w) => printTextWidth(w, nameSize) > room.half))
    ? 1
    : 2;

/** Height of the tallest column when the names fill columns no taller than `limit` in order. */
function stack(names: readonly string[], room: Room, limit = room.height) {
  const width = columnsOf(names, room) === 1 ? room.full : room.half;
  let columns = 1;
  let used = 0;
  let total = 0;
  for (const name of names) {
    const height = nameLines(name, width) * NAME_LINE + NAME_GAP;
    if (used > 0 && used + height > limit) {
      columns += 1;
      used = 0;
    }
    used += height;
    total += height;
  }
  return { columns, total };
}

interface CardPart extends TableCard {
  /** Which card of its table this is, from 1. */
  part: number;
  parts: number;
}

/**
 * A table whose names do not fit one card at a readable size gets more cards rather than
 * smaller type.
 */
function cardsOf(table: TableCard, room: Room): CardPart[] {
  const fits = (names: readonly string[]) => stack(names, room).columns <= columnsOf(names, room);
  let groups: string[][] = [[]];
  for (const name of table.names) {
    const last = groups.at(-1)!;
    if (last.length === 0 || fits([...last, name])) last.push(name);
    else groups.push([name]);
  }
  // Evenly shared cards look deliberate; a last card with two names does not.
  const share = Math.ceil(table.names.length / groups.length);
  const even = groups.map((_, i) => table.names.slice(i * share, (i + 1) * share));
  if (even.every((names) => names.length > 0 && fits(names))) groups = even;
  return groups.map((names, i) => ({
    label: table.label,
    names,
    part: i + 1,
    parts: groups.length,
  }));
}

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
.card-names div{break-inside:avoid;line-height:1.15;margin-bottom:1.3mm;text-wrap:balance}
.card-foot{flex:none;width:100%;margin-top:3.5mm}
.card-couple{width:73mm;height:8mm;overflow:hidden;font-size:13pt;display:flex;align-items:center;justify-content:center;line-height:1.1}
/* Scanned standing up from a chair: much under 24mm a phone struggles. */
.card-qr{width:24mm;height:24mm;margin:1.5mm auto 0}
.card-qr svg{display:block;width:100%;height:100%}
.named .card-inner{top:9.5mm;bottom:8.5mm}
.named .card-kicker{margin-top:1mm}
.card.crowded .card-inner{left:10mm;right:10mm;top:8mm;bottom:8mm}
.card.crowded .card-number,.card.crowded .card-names,.card.crowded .card-couple{width:75mm}
.card.crowded .card-kicker{margin-top:0}
.crowded .card-names{margin-top:1mm}
.card.arched .card-number{width:62mm}
.card.arched .card-names{width:69mm}
.crowded .card-foot{margin-top:1.5mm}
.crowded .card-couple{height:6.5mm}
.card-find{font-size:6.8pt;margin-top:1.2mm;letter-spacing:.18em;text-transform:uppercase}`;

function card(
  table: CardPart,
  at: number,
  options: TableCardOptions,
  context: DocumentContext,
): string {
  const { strings, theme } = context;
  const named = table.names.length > 0;
  const long = [...table.label].length;
  // Digits stand in the display face; the size steps down for labels such as "VIP 2".
  const arch = theme.frame === 'arch';
  const room = arch ? ARCH_ROOM : ROOM;
  const crowded = stack(table.names, room, Infinity).total > CROWDED_HEIGHT;
  const full = long <= 2 ? (named ? 46 : 118) : long <= 4 ? (named ? 34 : 70) : named ? 24 : 40;
  const size = crowded ? Math.min(full, 32) : full;
  const height = crowded ? 11 : named ? 16 : 54;
  const names = named
    ? `<div class="card-names serif${columnsOf(table.names, room) === 2 ? ' two' : ''}" data-names="${NAME_MIN_PT}">${table.names.map((n) => `<div>${esc(n)}</div>`).join('')}</div>`
    : '<div style="flex:1"></div>';
  const script = fontStack(theme.display).script;
  const foot = options.qr
    ? `<div class="card-qr">${options.qr}</div><div class="card-find muted">${esc(strings.findTable)}</div>`
    : `<div class="card-find muted">${esc(options.date)}</div>`;
  const column = at % 2;
  const row = Math.floor(at / 2);
  return `<article class="card${arch ? ' arched' : ''}${named ? ' named' : ''}${crowded ? ' crowded' : ''}" style="left:${LEFT + column * WIDTH}mm;top:${TOP + row * HEIGHT}mm">
${frame(theme.frame)}
<div class="card-inner">
  <div class="card-kicker caps accent"${arch ? ` style="margin-top:${crowded ? 6 : 9}mm"` : ''}>${esc(table.parts > 1 ? `${strings.table} · ${table.part}/${table.parts}` : strings.table)}</div>
  <div class="card-number display" style="font-size:${size}pt;height:${height}mm" data-fit="18">${esc(table.label)}</div>
  ${crowded ? '' : sprig(named ? 26 : 40)}
  ${names}
  <div class="card-foot">
    <div class="card-couple display" style="font-size:${script ? 17 : 13}pt" data-fit="5">${esc(coupleLine(context))}</div>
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
  const room = context.theme.frame === 'arch' ? ARCH_ROOM : ROOM;
  const all = tables.flatMap((table) => cardsOf(table, room));
  for (let i = 0; i < all.length; i += PER_PAGE) {
    const cards = all.slice(i, i + PER_PAGE).map((t, at) => card(t, at, options, context));
    pages.push(
      `<section class="sheet sheet-a4">${cropMarks(
        [LEFT, LEFT + WIDTH, LEFT + 2 * WIDTH],
        [TOP, TOP + HEIGHT, TOP + 2 * HEIGHT],
      )}${cards.join('')}</section>`,
    );
  }
  return { css: CSS, html: pages.join('') };
}

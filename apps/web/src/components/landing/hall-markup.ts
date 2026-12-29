/**
 * The inside of the hall drawing as one string, built on the server from the scene in
 * hall-scene.ts and the page's own words (never anything a visitor typed; text is escaped all the
 * same). As one string the page data carries it once and compactly instead of as an element
 * tree, and a chair carries no class or time of its own: its group gives both, and the CSS counts
 * its place among its siblings.
 */
import type { Locale } from '@wp/config/locales';
import { shortName, type PlacedElement } from '@wp/core/floor';
import css from './hall-drawing.module.css';
import seatCss from './hall-seats.module.css';
import {
  CHAIR_RADIUS,
  CHIP_HEIGHT,
  chipWidth,
  COUPLE_NAMES,
  DANCE_FLOOR,
  FAMILY_CHAIRS,
  FAMILY_CHIP,
  FAMILY_NAMES,
  FAMILY_OFFSET,
  HALL,
  orderOf,
  s,
  STAGE,
  startOf,
  TABLES,
  TIMES,
  VIEW,
  WALL_TIMES,
  WALLS,
  type Table,
  type Wave,
} from './hall-scene';

export interface HallWords {
  stage: string;
  danceFloor: string;
  family: string;
  /** First names of the couple. */
  couple: readonly [string, string];
  /** Full names of the family, in the order of their chairs. */
  people: readonly [string, string, string, string];
}

type Attrs = Record<string, string | number | undefined>;

const escape = (text: string): string =>
  text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** One element; without a body it closes itself, which SVG inside HTML allows. */
function el(name: string, attrs: Attrs, body?: string): string {
  let out = `<${name}`;
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) out += ` ${key}="${escape(String(value))}"`;
  }
  return body === undefined ? `${out}/>` : `${out}>${body}</${name}>`;
}

const vars = (values: Record<string, string | number>): string =>
  Object.entries(values)
    .map(([key, value]) => `--${key}:${value}`)
    .join(';');

const GRID_STEP = 100;

function gridPath(): string {
  const { widthCm: w, heightCm: h } = HALL;
  const lines: string[] = [];
  for (let x = GRID_STEP; x < w; x += GRID_STEP) lines.push(`M${x} 0V${h}`);
  for (let y = GRID_STEP; y < h; y += GRID_STEP) lines.push(`M0 ${y}H${w}`);
  return lines.join('');
}

/**
 * An ink chip like the editor's size chip; `align` says which end sits on the point, `hang`
 * that its top edge does rather than its middle. Drawn at a 100-unit type size and scaled in
 * CSS, so each window width gets its own size.
 */
function chip(
  { x, y, text }: { x: number; y: number; text: string },
  motion: { className: string | undefined; at: number },
  { align = 'middle', hang = false }: { align?: 'middle' | 'end'; hang?: boolean } = {},
): string {
  const width = chipWidth(text);
  const left = align === 'end' ? -width : -width / 2;
  const top = hang ? 0 : -CHIP_HEIGHT / 2;
  const face =
    el('rect', { x: left, y: top, width, height: CHIP_HEIGHT, rx: 27 }) +
    el('text', { x: left + width / 2, y: top + CHIP_HEIGHT / 2 + 4 }, escape(text));
  const moving = el(
    'g',
    { class: motion.className, style: vars({ d: s(motion.at) }) },
    el('g', { class: css.chipScale }, face),
  );
  return el('g', { transform: `translate(${x} ${y})` }, moving);
}

/** The floor with its metre grid, then the walls one after another, clockwise from the top. */
function room(): string {
  const { widthCm: w, heightCm: h } = HALL;
  const floor = el(
    'g',
    { class: css.fade, style: vars({ d: s(TIMES.fill.at), for: s(TIMES.fill.for) }) },
    el('rect', { class: css.floor, width: w, height: h }) +
      el('path', { class: css.grid, d: gridPath() }),
  );
  const walls = WALLS.map((wall, i) =>
    el('path', {
      d: `M${wall.from.x} ${wall.from.y}L${wall.to.x} ${wall.to.y}`,
      pathLength: 1,
      style: vars({ d: s(WALL_TIMES[i]!.at), for: s(WALL_TIMES[i]!.for) }),
    }),
  ).join('');
  return floor + el('g', { class: css.walls }, walls);
}

function fixture(element: PlacedElement, caption: string, at: number, boards = false): string {
  const { x, y, w, h } = element;
  const box = { x: x - w / 2, y: y - h / 2, width: w, height: h };
  let lines = '';
  for (let bx = box.x + 80; bx < box.x + w - 20; bx += 80) lines += `M${bx} ${box.y}v${h}`;
  const body = boards
    ? el('rect', { class: css.danceFloor, ...box }) +
      el('path', { class: css.boards, d: lines }) +
      el('rect', { class: css.fixtureLine, ...box })
    : el('rect', { class: css.stage, ...box });
  return el(
    'g',
    { class: css.settle, style: vars({ d: s(at) }) },
    body + el('text', { class: css.caption, x, y }, escape(caption)),
  );
}

function tableTop(table: Table): string {
  const { element, label, chairs } = table;
  const order = orderOf(table.id);
  const count = `${chairs.filter((c) => c.seated || c.family).length}/${element.seatCount}`;
  const counted = vars({ d: s(startOf(TIMES.count, order)) });
  const { x, y, w, h } = element;
  // A shallow table: the count sits beside the number, as in the editor.
  const body =
    element.type === 'round'
      ? el('circle', { class: css.table, cx: x, cy: y, r: w / 2 }) +
        el('text', { class: css.number, x, y }, label) +
        el('text', { class: `${css.count} ${css.below}`, x, y, style: counted }, count)
      : el('rect', { class: css.table, x: x - w / 2, y: y - h / 2, width: w, height: h }) +
        el(
          'text',
          { class: css.pair, x, y },
          el('tspan', { class: css.numberSpan }, label) +
            el('tspan', { class: css.count, dx: '0.45em', style: counted }, count),
        );
  return el('g', { class: css.settle, style: vars({ d: s(startOf(TIMES.table, order)) }) }, body);
}

/** One table's chairs, or its guests: the group says when the first one comes. */
function seats(
  className: string | undefined,
  wave: Wave,
  order: number,
  dots: readonly { x: number; y: number }[],
  r: number,
): string {
  const style = vars({ at: s(startOf(wave, order)), seat: s(wave.seat ?? 0) });
  const body = dots.map((dot) => el('circle', { cx: dot.x, cy: dot.y, r })).join('');
  return el('g', { class: className, style }, body);
}

function chairsOf(table: Table): string {
  const order = orderOf(table.id);
  return (
    seats(seatCss.chairs, TIMES.chair, order, table.chairs, CHAIR_RADIUS - 1) +
    seats(
      seatCss.guests,
      TIMES.guest,
      order,
      table.chairs.filter((c) => c.seated),
      CHAIR_RADIUS,
    )
  );
}

function family(words: HallWords): string {
  const dots = FAMILY_CHAIRS.map((c) => el('circle', { cx: c.x, cy: c.y, r: CHAIR_RADIUS }));
  const label = chip(
    { ...FAMILY_CHIP, text: words.family },
    { className: css.chipOut, at: TIMES.chipOut },
    { hang: true },
  );
  const arriving = el(
    'g',
    { class: css.familyIn, style: vars({ d: s(TIMES.familyIn) }) },
    el('g', { class: css.dots }, dots.join('')) + label,
  );
  return el(
    'g',
    { class: css.familyMove, style: vars({ d: s(TIMES.familyMove), dy: FAMILY_OFFSET }) },
    arriving,
  );
}

const short = (full: string) => {
  const [firstName = '', ...rest] = full.split(' ');
  return shortName({ firstName, lastName: rest.join(' ') });
};

/** The couple appears with its table's guests, the family once it has sat down. */
function names(words: HallWords): string {
  const couple = COUPLE_NAMES.map((p, i) =>
    el('text', { x: p.x, y: p.y }, escape(words.couple[i]!)),
  );
  const people = FAMILY_NAMES.map((p, i) =>
    el('text', { x: p.x, y: p.y, 'text-anchor': p.anchor }, escape(short(words.people[i]!))),
  );
  const coupleAt = startOf(TIMES.guest, orderOf('t1'));
  return (
    el(
      'g',
      { class: `${css.names} ${css.couple}`, style: vars({ d: s(coupleAt) }) },
      couple.join(''),
    ) + el('g', { class: css.names, style: vars({ d: s(TIMES.names) }) }, people.join(''))
  );
}

/** Each wall's length lands as its wall is finished. */
function lengths(locale: Locale): string {
  const metres = new Intl.NumberFormat(locale, { style: 'unit', unit: 'meter' });
  const { widthCm: w, heightCm: h } = HALL;
  // Its end sits just inside the margin, so on phones the wider chip grows into the hall.
  return (
    chip(
      { x: w / 2, y: 0, text: metres.format(w / 100) },
      { className: css.land, at: WALL_TIMES[0]!.for },
    ) +
    chip(
      { x: VIEW.x + VIEW.width - 20, y: h / 2, text: metres.format(h / 100) },
      { className: css.land, at: WALL_TIMES[0]!.for + WALL_TIMES[1]!.for },
      { align: 'end' },
    )
  );
}

/** Everything inside the drawing's `<svg>`, finished; the CSS runs it under `[data-state]`. */
export function hallMarkup(locale: Locale, words: HallWords): string {
  return [
    el('rect', {
      'data-clock': '',
      class: css.clock,
      width: 1,
      height: 1,
      style: vars({ end: s(TIMES.end) }),
    }),
    room(),
    fixture(STAGE, words.stage, TIMES.stage),
    fixture(DANCE_FLOOR, words.danceFloor, TIMES.danceFloor, true),
    ...TABLES.map(tableTop),
    ...TABLES.map(chairsOf),
    names(words),
    family(words),
    lengths(locale),
  ].join('');
}

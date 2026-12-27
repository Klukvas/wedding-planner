/**
 * From the data of a wedding to the parts of a document. Pure apart from reading fonts: the
 * service that loads the data decides who may see what, this module only lays it out.
 */
import type { PrintKind } from '@wp/core/contracts/print';
import { isTableType, type HallPart, type PersonName } from '@wp/core/floor';
import {
  compareTables,
  kitchenSummary,
  type KitchenDish,
  type KitchenGuest,
  type KitchenSummary,
  type PaperSize,
} from '@wp/core/print';
import { csvLine } from '@wp/core/guests/export';
import { kitchenDocument } from './documents/kitchen.js';
import { listDocument } from './documents/list.js';
import { placeCardsDocument, type PlaceCard } from './documents/place-cards.js';
import { planDocument, type PlanData, type PlanElement } from './documents/plan.js';
import { tableCardsDocument, type TableCard } from './documents/table-cards.js';
import { timelineDocument, type TimelineDocumentEvent } from './documents/timeline.js';
import { htmlDocument, type DocumentContext, type DocumentPart } from './html.js';

export interface Attendee {
  id: string;
  firstName: string;
  lastName: string;
  ageGroup: KitchenGuest['ageGroup'];
  status: KitchenGuest['status'];
  dishId: string | null;
  dietary: string | null;
}

export interface HallSnapshot {
  widthCm: number;
  heightCm: number;
  parts: HallPart[];
  elements: PlanElement[];
  seats: { guestId: string; elementId: string; seatIndex: number }[];
}

export interface EventData {
  id: string;
  /** "Reception · 15 June 2030" */
  subtitle: string;
  date: string;
  /** null while the event has no floor plan. */
  hall: HallSnapshot | null;
  guests: Attendee[];
  menu: KitchenDish[];
}

export interface PrintData {
  events: EventData[];
  timeline: TimelineDocumentEvent[];
  /** QR markup for the table cards; null when the finder is off. */
  qr: string | null;
}

export interface PrintOptions {
  paper: PaperSize;
  names: boolean;
  dietary: boolean;
  allergyNames: boolean;
}

interface Seated {
  guest: Attendee;
  table: PlanElement;
  /** null at a table nobody numbered. */
  label: string | null;
  seatIndex: number;
}

/** Guests at a table, without those who declined, in the order of tables and seats. */
function seated(event: EventData): Seated[] {
  if (!event.hall) return [];
  const guests = new Map(event.guests.map((g) => [g.id, g]));
  const tables = new Map(event.hall.elements.map((e) => [e.id, e]));
  return event.hall.seats
    .flatMap((seat) => {
      const guest = guests.get(seat.guestId);
      const table = tables.get(seat.elementId);
      return guest && table && guest.status !== 'declined'
        ? [{ guest, table, label: table.tableLabel?.trim() || null, seatIndex: seat.seatIndex }]
        : [];
    })
    .sort(
      (a, b) =>
        compareTables(a.table.tableLabel ?? '', b.table.tableLabel ?? '') ||
        a.table.id.localeCompare(b.table.id) ||
        a.seatIndex - b.seatIndex,
    );
}

function planData(event: EventData): PlanData {
  const hall = event.hall!;
  const seats = new Map<string, Map<number, PersonName>>();
  for (const { guest, table, seatIndex } of seated(event)) {
    let at = seats.get(table.id);
    if (!at) seats.set(table.id, (at = new Map()));
    at.set(seatIndex, { firstName: guest.firstName, lastName: guest.lastName });
  }
  const { widthCm, heightCm, parts, elements } = hall;
  return { widthCm, heightCm, parts, elements, seats };
}

function listGuests(event: EventData) {
  const tableOf = new Map(seated(event).map((s) => [s.guest.id, s.label]));
  return event.guests
    .filter((g) => g.status !== 'declined')
    .map((g) => ({
      firstName: g.firstName,
      lastName: g.lastName,
      table: tableOf.get(g.id) ?? null,
    }));
}

const fullName = (g: { firstName: string; lastName: string }) =>
  `${g.firstName} ${g.lastName}`.trim();

function tableCards(event: EventData, names: boolean): TableCard[] {
  const people = seated(event);
  return (event.hall?.elements ?? [])
    .filter((e) => isTableType(e.type) && e.tableLabel)
    .sort((a, b) => compareTables(a.tableLabel!, b.tableLabel!) || a.id.localeCompare(b.id))
    .map((table) => ({
      label: table.tableLabel!,
      names: names
        ? people.filter((p) => p.table.id === table.id).map((p) => fullName(p.guest))
        : [],
    }));
}

function placeCards(event: EventData): PlaceCard[] {
  return seated(event).map(({ guest, label }) => ({
    firstName: guest.firstName,
    lastName: guest.lastName,
    table: label,
  }));
}

export function eventSummary(event: EventData, options: PrintOptions): KitchenSummary {
  const at = new Map(seated(event).map((s) => [s.guest.id, s]));
  return kitchenSummary(
    event.guests.map((guest) => {
      const seat = at.get(guest.id);
      return {
        name: fullName(guest),
        ageGroup: guest.ageGroup,
        status: guest.status,
        dishId: guest.dishId,
        table: seat?.label ?? null,
        tableId: seat?.table.id ?? null,
        seat: seat?.seatIndex ?? null,
        dietary: options.dietary ? guest.dietary : null,
      };
    }),
    event.menu,
    { withNames: options.allergyNames },
  );
}

const kitchen = (data: PrintData, options: PrintOptions, context: DocumentContext) =>
  kitchenDocument(
    data.events.map((event) => ({
      subtitle: event.subtitle,
      summary: eventSummary(event, options),
      dietary: options.dietary,
    })),
    context,
  );

/** The parts of a PDF; empty when there is nothing to print. */
export function composeParts(
  kind: PrintKind,
  data: PrintData,
  options: PrintOptions,
  context: DocumentContext,
): DocumentPart[] {
  const [event] = data.events;
  const hall = () =>
    event?.hall
      ? [
          planDocument(
            planData(event),
            { paper: options.paper, names: options.names, subtitle: event.subtitle },
            context,
          ),
        ]
      : [];
  const list = () => {
    const guests = event ? listGuests(event) : [];
    return guests.length ? [listDocument(guests, event!.subtitle, context)] : [];
  };
  const tables = () => {
    const cards = event ? tableCards(event, options.names) : [];
    return cards.length
      ? [tableCardsDocument(cards, { qr: data.qr, date: event!.subtitle }, context)]
      : [];
  };
  const places = () => {
    const cards = event ? placeCards(event) : [];
    return cards.length ? [placeCardsDocument(cards, context)] : [];
  };
  switch (kind) {
    case 'floor_plan':
      return hall();
    case 'seating_list':
      return list();
    case 'table_cards':
      return tables();
    case 'place_cards':
      return places();
    case 'kitchen_summary':
      return data.events.length ? [kitchen(data, options, context)] : [];
    case 'timeline':
      return data.timeline.length ? [timelineDocument(data.timeline, context)] : [];
    case 'print_package':
      return event
        ? [...hall(), ...list(), ...tables(), ...places(), kitchen(data, options, context)]
        : [];
    case 'kitchen_csv':
      return [];
  }
}

export function composeHtml(
  kind: PrintKind,
  data: PrintData,
  options: PrintOptions,
  context: DocumentContext,
): string | null {
  const parts = composeParts(kind, data, options, context);
  return parts.length ? htmlDocument(context, parts, { numbered: kind === 'print_package' }) : null;
}

/** The kitchen summary as a spreadsheet: one row per dish or note of a table. */
export function kitchenCsv(
  data: PrintData,
  options: PrintOptions,
  context: DocumentContext,
): string | null {
  if (data.events.length === 0) return null;
  const { csv, noDish } = context.strings;
  const names = options.dietary && options.allergyNames;
  const header = [csv.event, csv.table, csv.category, csv.item, csv.childMenu, csv.count];
  if (names) header.push(csv.guest, csv.seat);
  // Last, so that spreadsheets built on the earlier columns keep reading the right ones.
  header.push(csv.pending);
  const rows: string[][] = [header];
  for (const event of data.events) {
    const summary = eventSummary(event, options);
    const line = (
      label: string,
      category: string,
      item: string,
      { child = false, count = 0, who = ['', ''], pending = '' } = {},
    ) => {
      const cells = [event.subtitle, label, category, item, child ? csv.yes : '', String(count)];
      rows.push([...cells, ...(names ? who : []), pending]);
    };
    /** Who is expected: confirmed in the count, the rest in their own column. */
    const people = (label: string, confirmed: number, pending: number) =>
      line(label, csv.guests, csv.expected, { count: confirmed, pending: String(pending) });
    for (const table of summary.tables) {
      const { noTable, unnamedTable } = context.strings;
      const label = table.table ?? (table.tableId === null ? noTable : unnamedTable);
      const row = (category: string, item: string, child: boolean, count: number, who?: string[]) =>
        line(label, category, item, { child, count, who });
      people(label, table.guests, table.pending);
      for (const dish of summary.dishes) {
        const count = table.dishes[dish.id];
        if (count) row(csv.dish, dish.label, dish.isChildMenu, count);
      }
      if (table.noDish) row(csv.dish, noDish, false, table.noDish);
      for (const allergy of table.allergies) {
        if (!names) row(csv.allergy, allergy.text, false, allergy.count);
        for (const person of allergy.people) {
          row(csv.allergy, allergy.text, false, 1, [
            person.name,
            person.seat === null ? '' : String(person.seat + 1),
          ]);
        }
      }
    }
    people(context.strings.total, summary.attending, summary.pending);
  }
  // The byte order mark keeps Cyrillic and Polish letters readable in spreadsheet programs.
  return `\uFEFF${rows.map(csvLine).join('')}`;
}

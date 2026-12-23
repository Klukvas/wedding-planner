/** Texts of the printed documents, from messages/<locale>/print.json. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES, type Locale } from '@wp/config/locales';
import { repoRoot } from '@wp/config/paths';
import { eventNames, type EventNames } from '../mail/event-names.js';

export interface PrintStrings {
  eventKinds: EventNames;
  planTitle: string;
  planScale: string;
  planNote: string;
  seatNumbersBeside: string;
  seatNumbersBelow: string;
  unnamedTable: string;
  emptyTable: string;
  sheet: string;
  metres: string;
  guestsByTable: string;
  listTitle: string;
  table: string;
  tableShort: string;
  noTable: string;
  findTable: string;
  kitchenTitle: string;
  attending: string;
  pending: string;
  adults: string;
  teens: string;
  children: string;
  infants: string;
  childMenus: string;
  dishes: string;
  dish: string;
  total: string;
  noDish: string;
  childMenu: string;
  byTable: string;
  guests: string;
  allergies: string;
  noAllergies: string;
  seat: string;
  sensitive: string;
  timelineTitle: string;
  zone: string;
  minutes: string;
  hours: string;
  nextDay: string;
  csv: {
    event: string;
    table: string;
    category: string;
    item: string;
    childMenu: string;
    count: string;
    guest: string;
    seat: string;
    dish: string;
    allergy: string;
    yes: string;
    pending: string;
    guests: string;
    expected: string;
  };
}

let cache: Record<Locale, PrintStrings> | undefined;

export function printStrings(locale: Locale): PrintStrings {
  cache ??= Object.fromEntries(
    LOCALES.map((l) => {
      const path = join(repoRoot(), 'messages', l, 'print.json');
      const { document } = JSON.parse(readFileSync(path, 'utf8')) as { document: PrintStrings };
      return [l, { ...document, eventKinds: eventNames(l) }];
    }),
  ) as Record<Locale, PrintStrings>;
  return cache[locale];
}

export const fill = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));

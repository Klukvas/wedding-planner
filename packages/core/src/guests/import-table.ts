import type { Country } from './cities.js';
import { unguardCell } from './export.js';
import {
  MAX_PLUS_ONES,
  type ImportGuest,
  type ImportHousehold,
  type ImportIssue,
  type ImportLimits,
  type ParsedImport,
} from './import-types.js';
import {
  parseAgeGroup,
  parseEmail,
  parseFlag,
  parseLanguage,
  parsePhone,
  parseSide,
} from './import-values.js';
import { foldText, splitFullName } from './names.js';

export const IMPORT_FIELDS = [
  'household',
  'firstName',
  'lastName',
  'fullName',
  'ageGroup',
  'side',
  'group',
  'tags',
  'phone',
  'email',
  'plusOne',
  'note',
  'transfer',
  'lodging',
  'language',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Field to 0-based column index. */
export type ColumnMapping = Partial<Record<ImportField, number>>;

const HEADERS: Record<ImportField, readonly string[]> = {
  household: [
    "сім'я",
    'родина',
    'сімʼя',
    'група запрошення',
    'rodzina',
    'gospodarstwo',
    'household',
    'family',
  ],
  firstName: ["ім'я", 'імя', 'imię', 'first name', 'firstname', 'given name'],
  lastName: ['прізвище', 'фамілія', 'nazwisko', 'last name', 'lastname', 'surname'],
  fullName: [
    'піб',
    "ім'я та прізвище",
    "прізвище та ім'я",
    'гість',
    'imię i nazwisko',
    'gość',
    'name',
    'full name',
    'guest',
  ],
  ageGroup: ['вік', 'вікова група', 'wiek', 'grupa wiekowa', 'age', 'age group'],
  side: ['сторона', 'чий гість', 'strona', 'side'],
  group: ['група', 'категорія', 'grupa', 'kategoria', 'group', 'category'],
  tags: ['теги', 'мітки', 'tagi', 'etykiety', 'tags', 'labels'],
  phone: ['телефон', 'номер телефону', 'моб', 'telefon', 'numer telefonu', 'phone', 'mobile'],
  email: ['e-mail', 'email', 'пошта', 'ел. пошта', 'mail', 'adres e-mail'],
  plusOne: ['+1', 'плюс один', 'плюс-один', 'osoba towarzysząca', 'plus one', 'plus-one'],
  note: ['примітка', 'коментар', 'нотатка', 'uwagi', 'notatka', 'note', 'notes', 'comment'],
  transfer: ['трансфер', 'transport', 'transfer'],
  lodging: ['проживання', 'ночівля', 'житло', 'nocleg', 'lodging', 'accommodation'],
  language: ['мова', 'język', 'language'],
};

const BY_HEADER = new Map<string, ImportField>(
  (Object.entries(HEADERS) as [ImportField, readonly string[]][]).flatMap(([field, names]) =>
    names.map((name) => [foldText(name), field] as const),
  ),
);

export const fieldForHeader = (header: string): ImportField | null =>
  BY_HEADER.get(foldText(header)) ?? null;

export interface TableShape {
  hasHeader: boolean;
  mapping: ColumnMapping;
}

/** A first line with a recognised column name is a header; otherwise guess name columns. */
export function guessShape(rows: readonly (readonly string[])[]): TableShape {
  const mapping: ColumnMapping = {};
  (rows[0] ?? []).forEach((header, index) => {
    const field = fieldForHeader(header);
    if (field && mapping[field] === undefined) mapping[field] = index;
  });
  const nameless = mapping.firstName === undefined && mapping.fullName === undefined;
  const hasHeader = Object.keys(mapping).length > 0;
  if (hasHeader) return { hasHeader, mapping };
  const width = Math.max(0, ...rows.slice(0, 20).map((row) => row.length));
  if (nameless && width > 0) return { hasHeader, mapping: { fullName: 0 } };
  return { hasHeader, mapping };
}

export function mapRows(
  rows: readonly (readonly string[])[],
  { hasHeader, mapping }: TableShape,
  country: Country,
  limits: ImportLimits,
): ParsedImport {
  const households: ImportHousehold[] = [];
  const issues: ImportIssue[] = [];
  // Latest household of each family name, and every one of them for contact matching.
  const named = new Map<string, ImportHousehold[]>();

  rows.forEach((cells, index) => {
    if (hasHeader && index === 0) return;
    if (cells.every((cell) => !cell.trim())) return;
    const row = index + 1;
    const cell = (field: ImportField) => {
      const column = mapping[field];
      return column === undefined ? '' : unguardCell((cells[column] ?? '').trim());
    };
    const warn = (code: ImportIssue['code'], field: ImportField) =>
      issues.push({ row, code, field, fatal: false });
    const read = <T>(
      field: ImportField,
      parse: (value: string) => T | null,
      code: ImportIssue['code'] = 'unknown_value',
    ): T | null => {
      const value = cell(field);
      if (!value) return null;
      const parsed = parse(value);
      if (parsed === null) warn(code, field);
      return parsed;
    };
    const limited = (field: ImportField, max: number): string | null => {
      const value = cell(field);
      if (value.length > max) warn('value_too_long', field);
      return value.slice(0, max) || null;
    };

    const split = splitFullName(cell('fullName'));
    let firstName = cell('firstName') || split.firstName;
    let lastName = cell('lastName') || (cell('firstName') ? '' : split.lastName);
    // A row with only a surname still names a person.
    if (!firstName && lastName) [firstName, lastName] = [lastName, ''];
    if (!firstName) {
      issues.push({ row, code: 'missing_name', fatal: true });
      return;
    }
    if (firstName.length > 80 || lastName.length > 80) {
      issues.push({ row, code: 'name_too_long', fatal: true });
      return;
    }

    const plus = cell('plusOne');
    const plusOnes = !plus ? 0 : /^\+?\d{1,2}$/.test(plus) ? Number(plus) : parseFlag(plus) ? 1 : 0;
    const tags = [
      ...new Set(
        cell('tags')
          .split(/[,;|]/)
          .map((tag) => tag.trim().slice(0, 40))
          .filter(Boolean),
      ),
    ].slice(0, limits.maxTags);

    const guest: ImportGuest = {
      row,
      firstName,
      lastName,
      ageGroup: read('ageGroup', parseAgeGroup) ?? 'adult',
      side: read('side', parseSide),
      groupName: limited('group', 80),
      tags,
      needsTransfer: read('transfer', parseFlag) ?? false,
      needsLodging: read('lodging', parseFlag) ?? false,
    };
    const phoneE164 = read('phone', (v) => parsePhone(v, country), 'invalid_phone');
    const email = read('email', parseEmail, 'invalid_email');
    const note = limited('note', 1000);
    const preferredLocale = read('language', parseLanguage);
    const name = limited('household', 80);

    // Different families may share a surname; a different contact tells them apart.
    const same = name ? (named.get(foldText(name)) ?? []) : [];
    const clashes = (other: ImportHousehold) =>
      (phoneE164 && other.phoneE164 && other.phoneE164 !== phoneE164) ||
      (email && other.email && other.email !== email);
    let household = [...same].reverse().find((other) => !clashes(other));

    if (household && household.guests.length >= limits.maxHouseholdSize) household = undefined;
    if (!household) {
      household = {
        name,
        phoneE164: null,
        email: null,
        note: null,
        preferredLocale: null,
        plusOnes: 0,
        guests: [],
      };
      households.push(household);
      if (name) named.set(foldText(name), [...same, household]);
    }
    household.guests.push(guest);
    household.phoneE164 ??= phoneE164;
    household.email ??= email;
    household.note ??= note;
    household.preferredLocale ??= preferredLocale;
    if (household.plusOnes + plusOnes > MAX_PLUS_ONES) warn('too_many_plus_ones', 'plusOne');
    household.plusOnes = Math.min(household.plusOnes + plusOnes, MAX_PLUS_ONES);
  });

  return { households, issues };
}

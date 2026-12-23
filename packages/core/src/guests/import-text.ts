import type { Country } from './cities.js';
import {
  MAX_PLUS_ONES,
  type ImportAgeGroup,
  type ImportGuest,
  type ImportHousehold,
  type ImportIssue,
  type ImportLimits,
  type ParsedImport,
} from './import-types.js';
import { parseAgeGroup, parseEmail, parsePhone } from './import-values.js';
import { splitFullName } from './names.js';

const EMAIL = /[^\s,;<>()]+@[^\s,;<>()]+\.[^\s,;<>()]+/g;
// At least nine digits, so "+1" is never taken for a number.
const PHONE = /\+?\d(?:[\s().-]?\d){8,14}/g;
const PLUS_WORDS =
  /(?:\+|(?<![\p{L}])(?:plus|плюс))\s*(?:one|один|jeden|особа|пара)(?![\p{L}])|osoba towarzysząca/giu;
const PLUS_COUNT =
  /(?:\+|(?<![\p{L}])(?:plus|плюс))\s*(\d{1,2})(?:\s*(?:дит\p{L}*|діт\p{L}*|dzieci|kids?))?/giu;
const NUMBERING = /^\s*(?:\d{1,4}[.)]\s+|[-–—•·*]\s+)/u;

/**
 * Pasted lists: one line per family or person, members separated by commas, "+1" for an unnamed
 * companion, "(дитина)", "(5 lat)" or a trailing "*" for children, "Name: members" to name a family.
 */
export function parseGuestText(text: string, country: Country, limits: ImportLimits): ParsedImport {
  const households: ImportHousehold[] = [];
  const issues: ImportIssue[] = [];

  text.split(/\r\n|\r|\n/).forEach((raw, index) => {
    const row = index + 1;
    let line = raw.replace(NUMBERING, '').trim();
    if (!line) return;
    const household: ImportHousehold = {
      name: null,
      phoneE164: null,
      email: null,
      note: null,
      preferredLocale: null,
      plusOnes: 0,
      guests: [],
    };

    line = line.replace(EMAIL, (found) => {
      const email = parseEmail(found);
      if (email) household.email ??= email;
      else issues.push({ row, code: 'invalid_email', fatal: false });
      return ' ';
    });
    line = line.replace(PHONE, (found) => {
      const phone = parsePhone(found, country);
      if (phone) household.phoneE164 ??= phone;
      else issues.push({ row, code: 'invalid_phone', fatal: false });
      return ' ';
    });
    line = line.replace(PLUS_COUNT, (_all, count: string) => {
      household.plusOnes += Number(count);
      return ',';
    });
    line = line.replace(PLUS_WORDS, () => {
      household.plusOnes += 1;
      return ',';
    });

    const prefix = /^([^:,;]{1,80}):(.*)$/.exec(line);
    if (prefix) {
      household.name = prefix[1]!.trim() || null;
      line = prefix[2]!;
    }

    for (const segment of line.split(/[,;\t]|\s[&+]\s/)) {
      const guest = parsePerson(segment, row);
      if (!guest) continue;
      if (guest.firstName.length > 80 || guest.lastName.length > 80) {
        issues.push({ row, code: 'name_too_long', fatal: true });
        continue;
      }
      household.guests.push(guest);
    }

    if (household.guests.length === 0) {
      issues.push({ row, code: 'missing_name', fatal: true });
    } else if (household.guests.length + household.plusOnes > limits.maxHouseholdSize) {
      issues.push({ row, code: 'household_too_large', fatal: true });
    } else {
      if (household.plusOnes > MAX_PLUS_ONES) {
        issues.push({ row, code: 'too_many_plus_ones', field: 'plusOne', fatal: false });
        household.plusOnes = MAX_PLUS_ONES;
      }
      households.push(household);
    }
  });

  return { households, issues };
}

function parsePerson(segment: string, row: number): ImportGuest | null {
  let ageGroup: ImportAgeGroup = 'adult';
  let name = segment.replace(/[([]([^)\]]*)[)\]]/g, (_all, inner: string) => {
    ageGroup = parseAgeGroup(inner) ?? ageGroup;
    return ' ';
  });
  if (name.includes('*')) {
    if (ageGroup === 'adult') ageGroup = 'child';
    name = name.replaceAll('*', ' ');
  }
  name = name.replace(/\s+/g, ' ').replace(/^[\s\-–—.]+|[\s\-–—]+$/g, '');
  if (!/\p{L}/u.test(name)) return null;
  return {
    row,
    ...splitFullName(name),
    ageGroup,
    side: null,
    groupName: null,
    tags: [],
    needsTransfer: false,
    needsLodging: false,
  };
}

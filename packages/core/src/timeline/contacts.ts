import { countryForTimezone } from '../guests/cities.js';
import { parsePhone } from '../guests/import-values.js';

export const PHONE_SEPARATOR = /[\p{Zs}\p{Dash}().]/u;

const phoneFormat = new RegExp(String.raw`^\p{Zs}*\+?(?:\d|${PHONE_SEPARATOR.source})+$`, 'u');

/** The import parser can extract a number from prose. Day contacts must be directly callable. */
export function contactPhone(value: string | null, timezone: string): string | null {
  if (!value || value.length > 32 || !phoneFormat.test(value)) return null;
  const formatted = value.replace(/\p{Zs}/gu, ' ').replace(/\p{Dash}/gu, '-');
  const phone = parsePhone(formatted, countryForTimezone(timezone));
  return phone && /^\+[1-9]\d{6,14}$/.test(phone) ? phone : null;
}

interface Responsibility {
  responsibleContactId: string | null;
  responsible: string | null;
}

export function sameResponsible(a: Responsibility, b: Responsibility): boolean {
  if (a.responsibleContactId || b.responsibleContactId) {
    return a.responsibleContactId === b.responsibleContactId;
  }
  return a.responsible !== null && a.responsible === b.responsible;
}

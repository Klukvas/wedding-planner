import { LOCALES } from '@wp/config/locales';
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { z } from 'zod';
import { CURRENCIES } from '../money.js';
import { isLocalDate, isLocalTime, isTimezone } from '../time.js';

export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const localeSchema = z.enum(LOCALES);
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const localDateSchema = z.string().refine(isLocalDate, 'invalid_date');
export const localTimeSchema = z.string().refine(isLocalTime, 'invalid_time');
export const timezoneSchema = z.string().max(64).refine(isTimezone, 'invalid_timezone');
export const currencySchema = z.enum(CURRENCIES);
// NUL and unpaired surrogates make the database refuse the write; the other control
// characters are never typed on purpose. Tab and line breaks stay.
const UNSAFE = '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\p{Surrogate}]';
const HAS_UNSAFE = new RegExp(UNSAFE, 'u');
const ALL_UNSAFE = new RegExp(UNSAFE, 'gu');

const isClean = (value: string) => !HAS_UNSAFE.test(value);

/** For text that is parsed rather than typed (pasted lists, files): repair instead of refuse. */
export const cleanText = (value: string) => value.replace(ALL_UNSAFE, ' ');

/** Every free-text field a person can fill in goes through this. */
export const textSchema = (max: number, min = 0) =>
  z.string().trim().min(min).max(max).refine(isClean, 'invalid_characters');

export const nameSchema = textSchema(80, 1);
export const httpsUrlSchema = z
  .url({ protocol: /^https$/ })
  .max(2000)
  .refine(isClean, 'invalid_characters');
export const versionSchema = z.number().int().nonnegative();

/** Parses national or international input into E.164. */
export function toE164(input: string, country: CountryCode = 'UA'): string | null {
  const parsed = parsePhoneNumberFromString(input, country);
  return parsed?.isValid() ? parsed.number : null;
}

export const phoneSchema = z
  .string()
  .trim()
  .max(32)
  .transform((value, ctx) => {
    const phone = toE164(value);
    if (phone) return phone;
    ctx.addIssue({ code: 'custom', message: 'invalid_phone' });
    return z.NEVER;
  });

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
export const nameSchema = z.string().trim().min(1).max(80);
export const httpsUrlSchema = z.url({ protocol: /^https$/ }).max(2000);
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

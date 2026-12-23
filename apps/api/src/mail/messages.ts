import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES, type Locale } from '@wp/config/locales';
import { repoRoot } from '@wp/config/paths';

export interface MailStrings {
  layout: { fallbackLink: string; unsubscribe: string; ignore: string };
  verifyEmail: TemplateStrings;
  resetPassword: TemplateStrings;
}

export interface TemplateStrings {
  subject: string;
  heading: string;
  body: string;
  action: string;
  note: string;
}

let cache: Record<Locale, MailStrings> | undefined;

/** messages/<locale>/mail.json, shared with the web dictionaries so copy is reviewed together. */
export function mailStrings(locale: Locale): MailStrings {
  cache ??= Object.fromEntries(
    LOCALES.map((code) => [
      code,
      JSON.parse(readFileSync(join(repoRoot(), 'messages', code, 'mail.json'), 'utf8')),
    ]),
  ) as Record<Locale, MailStrings>;
  return cache[locale];
}

export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

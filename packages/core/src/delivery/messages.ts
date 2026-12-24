/**
 * The words that travel with a household's link. The wording lives in the dictionaries; the
 * caller passes the templates of the recipient's language.
 */
import type { Locale } from '@wp/config/locales';
import type { LocalDate } from '../time.js';

export interface ShareTemplates {
  invitation: string;
  invitationDeadline: string;
  reminder: string;
  reminderDeadline: string;
}

export type SharePurpose = 'invitation' | 'reminder';

export interface ShareFacts {
  partner1Name: string;
  partner2Name: string;
  weddingDate: LocalDate;
  deadline: LocalDate | null;
}

/** A calendar date in words, e.g. "15 червня 2030 р.". */
export function formatDay(date: LocalDate, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

export function shareText(
  templates: ShareTemplates,
  purpose: SharePurpose,
  facts: ShareFacts,
  locale: Locale,
): string {
  const key = facts.deadline ? (`${purpose}Deadline` as const) : purpose;
  return fillTemplate(templates[key], {
    partner1: facts.partner1Name,
    partner2: facts.partner2Name,
    date: formatDay(facts.weddingDate, locale),
    deadline: facts.deadline ? formatDay(facts.deadline, locale) : '',
  });
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES, type Locale } from '@wp/config/locales';
import { fillTemplate, type ShareTemplates } from '@wp/core/delivery';
import { repoRoot } from '@wp/config/paths';
import { eventNames, type EventNames } from './event-names.js';

export interface HouseholdStrings {
  subject: string;
  eyebrow: string;
  body: string;
  when: string;
  deadline: string;
  action: string;
  note: string;
}

/** Column names and values of the guest list export. */
export interface ExportStrings {
  sheet: string;
  household: string;
  firstName: string;
  lastName: string;
  age: string;
  side: string;
  group: string;
  tags: string;
  phone: string;
  email: string;
  transfer: string;
  lodging: string;
  answer: string;
  dish: string;
  table: string;
  dietary: string;
  yes: string;
  attending: string;
  declined: string;
  pending: string;
  notInvited: string;
  ageGroups: Record<'adult' | 'teen' | 'child' | 'infant', string>;
  both: string;
  eventKinds: EventNames;
}

export interface MailStrings {
  export: ExportStrings;
  layout: { fallbackLink: string; unsubscribe: string; ignore: string };
  verifyEmail: TemplateStrings;
  resetPassword: TemplateStrings;
  share: ShareTemplates & { title: string };
  guestPrivacy: { source: string; policy: string };
  householdInvite: HouseholdStrings;
  householdReminder: HouseholdStrings;
  digest: {
    subject: string;
    heading: string;
    body: string;
    answers: string;
    other: string;
    message: string;
    more: string;
    action: string;
    note: string;
  };
  deadline: {
    subject: string;
    heading: string;
    body: string;
    unanswered: string;
    emailed: string;
    manual: string;
    action: string;
    note: string;
  };
  payment: {
    subjectSoon: string;
    subjectToday: string;
    heading: string;
    bodySoon: string;
    bodyToday: string;
    vendor: string;
    amount: string;
    action: string;
    note: string;
  };
  teamInvite: {
    subject: string;
    eyebrow: string;
    heading: string;
    bodyCouple: string;
    bodyHelper: string;
    action: string;
    note: string;
  };
  studioMemberInvite: InviteStrings;
  studioLinkInvite: InviteStrings;
  /** To the studio owner when a team member invites a couple. */
  studioCoupleNotice: InviteStrings;
  /** Column headings and states of the studio's wedding list export. */
  weddingExport: Record<
    | 'couple'
    | 'date'
    | 'city'
    | 'status'
    | 'households'
    | 'answered'
    | 'unseated'
    | 'notSent'
    | 'active'
    | 'archived'
    | 'read_only',
    string
  >;
}

export interface InviteStrings {
  subject: string;
  eyebrow: string;
  heading: string;
  body: string;
  action: string;
  note: string;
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
    LOCALES.map((code) => {
      const path = join(repoRoot(), 'messages', code, 'mail.json');
      const strings = JSON.parse(readFileSync(path, 'utf8')) as MailStrings;
      strings.export.eventKinds = eventNames(code);
      return [code, strings];
    }),
  ) as Record<Locale, MailStrings>;
  return cache[locale];
}

export const fill = fillTemplate;

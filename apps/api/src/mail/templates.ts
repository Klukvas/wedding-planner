/** The product's optional and transactional e-mails. Pure: data in, subject and bodies out. */
import type { Locale } from '@wp/config/locales';
import { formatDay } from '@wp/core/delivery';
import type { LocalDate } from '@wp/core/time';
import { renderEmail, type EmailContent } from './layout.js';
import { fill, mailStrings } from './messages.js';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

interface Envelope {
  locale: Locale;
  brandName: string;
}

// Names are free text: a line break in one must not reach a mail header.
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

function render(
  envelope: Envelope,
  subject: string,
  content: Omit<EmailContent, 'locale' | 'brandName' | 'subject'>,
): RenderedEmail {
  const line = oneLine(subject);
  return { subject: line, ...renderEmail({ ...envelope, subject: line, ...content }) };
}

export interface HouseholdMailData {
  purpose: 'invitation' | 'reminder';
  partner1Name: string;
  partner2Name: string;
  weddingDate: LocalDate;
  city: string;
  deadline: LocalDate | null;
  url: string;
  unsubscribeUrl: string;
  policyUrl?: string;
  /** The couple's own words, instead of the standard paragraph. */
  message?: string;
}

export function householdEmail(envelope: Envelope, data: HouseholdMailData): RenderedEmail {
  const strings = mailStrings(envelope.locale);
  const own = data.purpose === 'invitation' ? strings.householdInvite : strings.householdReminder;
  const values = {
    partner1: data.partner1Name,
    partner2: data.partner2Name,
    date: formatDay(data.weddingDate, envelope.locale),
    city: data.city,
    deadline: data.deadline ? formatDay(data.deadline, envelope.locale) : '',
  };
  return render(envelope, fill(own.subject, values), {
    eyebrow: own.eyebrow,
    heading: `${data.partner1Name} & ${data.partner2Name}`,
    paragraphs: data.message
      ? data.message.split(/\n+/).filter((line) => line.trim())
      : [fill(own.body, values)],
    details: [fill(own.when, values), ...(data.deadline ? [fill(own.deadline, values)] : [])],
    action: { label: own.action, url: data.url },
    note: own.note,
    guestPrivacy: { ...strings.guestPrivacy, url: data.policyUrl },
    unsubscribeUrl: data.unsubscribeUrl,
  });
}

export interface DigestLine {
  name: string;
  kind: 'answers' | 'message' | 'other';
  yes: number;
  no: number;
}

const DIGEST_LINES = 10;

export function digestEmail(
  envelope: Envelope,
  data: { households: DigestLine[]; url: string; unsubscribeUrl: string },
): RenderedEmail {
  const strings = mailStrings(envelope.locale).digest;
  const count = String(data.households.length);
  const lines = data.households
    .slice(0, DIGEST_LINES)
    .map((h) => fill(strings[h.kind], { name: h.name, yes: String(h.yes), no: String(h.no) }));
  const rest = data.households.length - lines.length;
  return render(envelope, fill(strings.subject, { count }), {
    heading: strings.heading,
    paragraphs: [fill(strings.body, { count })],
    details: [...lines, ...(rest > 0 ? [fill(strings.more, { count: String(rest) })] : [])],
    action: { label: strings.action, url: data.url },
    note: strings.note,
    unsubscribeUrl: data.unsubscribeUrl,
  });
}

export function deadlineEmail(
  envelope: Envelope,
  data: {
    couple: string;
    deadline: LocalDate;
    unanswered: number;
    emailed: number;
    url: string;
    unsubscribeUrl: string;
  },
): RenderedEmail {
  const strings = mailStrings(envelope.locale).deadline;
  const values = { couple: data.couple, deadline: formatDay(data.deadline, envelope.locale) };
  const count = (template: string, n: number) => fill(template, { count: String(n) });
  return render(envelope, fill(strings.subject, values), {
    heading: strings.heading,
    paragraphs: [fill(strings.body, values)],
    details: [
      count(strings.unanswered, data.unanswered),
      count(strings.emailed, data.emailed),
      count(strings.manual, data.unanswered - data.emailed),
    ],
    action: { label: strings.action, url: data.url },
    note: strings.note,
    unsubscribeUrl: data.unsubscribeUrl,
  });
}

export function paymentEmail(
  envelope: Envelope,
  data: {
    today: boolean;
    vendor: string;
    amount: string;
    dueDate: LocalDate;
    url: string;
    unsubscribeUrl: string;
  },
): RenderedEmail {
  const strings = mailStrings(envelope.locale).payment;
  const values = {
    vendor: data.vendor,
    amount: data.amount,
    date: formatDay(data.dueDate, envelope.locale),
  };
  return render(envelope, fill(data.today ? strings.subjectToday : strings.subjectSoon, values), {
    heading: strings.heading,
    paragraphs: [fill(data.today ? strings.bodyToday : strings.bodySoon, values)],
    details: [fill(strings.vendor, values), fill(strings.amount, values)],
    action: { label: strings.action, url: data.url },
    note: strings.note,
    unsubscribeUrl: data.unsubscribeUrl,
  });
}

/** Invitation to a wedding's team, for the couple or a helper. */
export interface TeamInviteData {
  inviter: string;
  couple: string;
  role: 'couple' | 'helper';
  days: number;
  url: string;
}

export function teamInviteEmail(envelope: Envelope, data: TeamInviteData): RenderedEmail {
  const strings = mailStrings(envelope.locale).teamInvite;
  const values = { inviter: data.inviter, couple: data.couple, days: String(data.days) };
  return render(envelope, fill(strings.subject, values), {
    eyebrow: strings.eyebrow,
    heading: fill(strings.heading, values),
    paragraphs: [fill(data.role === 'couple' ? strings.bodyCouple : strings.bodyHelper, values)],
    action: { label: strings.action, url: data.url },
    note: fill(strings.note, values),
  });
}

/** Invitation into a studio's team, or for a studio into a couple's wedding. */
export interface StudioInviteData {
  kind: 'studioMemberInvite' | 'studioLinkInvite';
  inviter: string;
  /** Name of the studio being joined. */
  studio?: string;
  /** "A & B" of the wedding the studio is asked to run. */
  couple?: string;
  days: number;
  url: string;
}

export function studioInviteEmail(envelope: Envelope, data: StudioInviteData): RenderedEmail {
  const strings = mailStrings(envelope.locale)[data.kind];
  const values = {
    inviter: data.inviter,
    studio: data.studio ?? '',
    couple: data.couple ?? '',
    days: String(data.days),
  };
  return render(envelope, fill(strings.subject, values), {
    eyebrow: strings.eyebrow,
    heading: fill(strings.heading, values),
    paragraphs: [fill(strings.body, values)],
    action: { label: strings.action, url: data.url },
    note: fill(strings.note, values),
  });
}

/** Tells the studio owner whom a team member is letting in as the couple. */
export interface StudioCoupleNoticeData {
  inviter: string;
  /** "A & B" */
  couple: string;
  email: string;
  url: string;
}

export function studioCoupleNoticeEmail(
  envelope: Envelope,
  data: StudioCoupleNoticeData,
): RenderedEmail {
  const strings = mailStrings(envelope.locale).studioCoupleNotice;
  const values = { inviter: data.inviter, couple: data.couple, email: data.email };
  return render(envelope, fill(strings.subject, values), {
    eyebrow: strings.eyebrow,
    heading: fill(strings.heading, values),
    paragraphs: [fill(strings.body, values)],
    action: { label: strings.action, url: data.url },
    note: strings.note,
  });
}

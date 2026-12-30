/** What a household receives, by messenger or e-mail, in its own language. */
import type { Locale } from '@wp/config/locales';
import type { SiteContent } from '@wp/core/contracts/site';
import { channelLinks, shareText, type SharePurpose } from '@wp/core/delivery';
import { containsLink } from '@wp/core/site/moderation';
import { fromDbDate, isDeadlinePassed, type LocalDate } from '@wp/core/time';
import type { Household, InviteToken, Wedding } from '@wp/db';
import type { AppConfig } from '../../config/env.js';
import { mailStrings } from '../../mail/messages.js';
import { householdEmail } from '../../mail/templates.js';
import { unsubscribeMail } from '../../mail/unsubscribe.js';
import type { MailMessage } from '../../providers/mail/mail.js';

export const householdLocale = (
  household: Pick<Household, 'preferredLocale'>,
  wedding: Pick<Wedding, 'locales' | 'defaultLocale'>,
): Locale => {
  const preferred = household.preferredLocale;
  return preferred && wedding.locales.includes(preferred) ? preferred : wedding.defaultLocale;
};

/** The reply date while it can still be met; a past one is never written into a message. */
export function openDeadline(
  wedding: Pick<Wedding, 'rsvpDeadline' | 'timezone'>,
  now: Date = new Date(),
): LocalDate | null {
  const deadline = wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline);
  return deadline && !isDeadlinePassed(deadline, wedding.timezone, now) ? deadline : null;
}

/** The token a message should carry: the newest one that was not withdrawn. */
export const activeToken = <T extends Pick<InviteToken, 'revokedAt' | 'createdAt' | 'id'>>(
  tokens: readonly T[],
): T | undefined =>
  tokens
    .filter((t) => !t.revokedAt)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))[0];

/** What the couple wrote to travel with the invitation link, in this language. */
const ownWords = (
  texts: SiteContent | undefined,
  purpose: SharePurpose,
  locale: Locale,
): string | undefined =>
  purpose === 'invitation' ? texts?.[locale]?.shareText?.trim() || undefined : undefined;

export function householdShare(
  wedding: Wedding,
  household: Pick<Household, 'preferredLocale' | 'phoneE164'>,
  url: string,
  purpose: SharePurpose,
  texts?: SiteContent,
) {
  const locale = householdLocale(household, wedding);
  const templates = mailStrings(locale).share;
  const text =
    ownWords(texts, purpose, locale) ??
    shareText(
      templates,
      purpose,
      {
        partner1Name: wedding.partner1Name,
        partner2Name: wedding.partner2Name,
        weddingDate: fromDbDate(wedding.date),
        deadline: openDeadline(wedding),
      },
      locale,
    );
  return { text, links: channelLinks({ url, text }, templates.title, household.phoneE164) };
}

export function householdMessage(
  config: AppConfig,
  wedding: Wedding,
  household: Household & { email: string },
  url: string,
  purpose: SharePurpose,
  texts?: SiteContent,
): MailMessage {
  const locale = householdLocale(household, wedding);
  const own = ownWords(texts, purpose, locale);
  const unsubscribe = unsubscribeMail(config, {
    kind: 'household',
    householdId: household.id,
    email: household.email,
  });
  const rendered = householdEmail(
    { locale, brandName: config.brand.name },
    {
      purpose,
      // Our mail must not carry an address somebody typed into a text field.
      message: own && !containsLink(own) ? own : undefined,
      partner1Name: wedding.partner1Name,
      partner2Name: wedding.partner2Name,
      weddingDate: fromDbDate(wedding.date),
      city: wedding.city,
      deadline: openDeadline(wedding),
      url,
      policyUrl: config.legalDocuments?.[locale].privacyUrl,
      unsubscribeUrl: unsubscribe.pageUrl,
    },
  );
  return { to: household.email, ...rendered, headers: unsubscribe.headers };
}

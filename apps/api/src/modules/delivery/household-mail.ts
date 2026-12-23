/** What a household receives, by messenger or e-mail, in its own language. */
import type { Locale } from '@wp/config/locales';
import { channelLinks, shareText, type SharePurpose } from '@wp/core/delivery';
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

export function householdShare(
  wedding: Wedding,
  household: Pick<Household, 'preferredLocale' | 'phoneE164'>,
  url: string,
  purpose: SharePurpose,
) {
  const locale = householdLocale(household, wedding);
  const templates = mailStrings(locale).share;
  const text = shareText(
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
): MailMessage {
  const unsubscribe = unsubscribeMail(config, {
    kind: 'household',
    householdId: household.id,
    email: household.email,
  });
  const rendered = householdEmail(
    { locale: householdLocale(household, wedding), brandName: config.brand.name },
    {
      purpose,
      partner1Name: wedding.partner1Name,
      partner2Name: wedding.partner2Name,
      weddingDate: fromDbDate(wedding.date),
      city: wedding.city,
      deadline: openDeadline(wedding),
      url,
      unsubscribeUrl: unsubscribe.pageUrl,
    },
  );
  return { to: household.email, ...rendered, headers: unsubscribe.headers };
}

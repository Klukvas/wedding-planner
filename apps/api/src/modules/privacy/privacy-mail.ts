/** Letters about deletion: they are sent whatever the notification settings say. */
import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@wp/config/locales';
import type { Db } from '@wp/db';
import type { AppConfig } from '../../config/env.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { renderEmail } from '../../mail/layout.js';
import { Mailer } from '../../mail/mailer.js';
import { fill, mailStrings, type MailStrings } from '../../mail/messages.js';

interface Letter {
  subject: string;
  heading: string;
  body: string;
  action: string;
  note: string;
}

export type PrivacyLetter =
  'weddingDeletion' | 'accountDeletion' | 'accountDeletionBlocked' | 'retentionNotice';

export interface Addressee {
  userId: string;
  email: string;
  locale: Locale;
}

type Strings = MailStrings & { privacy: Record<PrivacyLetter, Letter> };

const RECIPIENT = { id: true, email: true, locale: true } as const;
const toAddressee = (u: { id: string; email: string; locale: Locale }): Addressee => ({
  userId: u.id,
  email: u.email,
  locale: u.locale,
});

export const formatDate = (date: string, locale: Locale): string =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(date));

@Injectable()
export class PrivacyMail {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly mailer: Mailer,
  ) {}

  /** The couple; when the wedding has none, the owners of the studio that runs it. */
  async weddingOwners(weddingId: string): Promise<Addressee[]> {
    const couple = await this.db.user.findMany({
      where: { weddingMemberships: { some: { weddingId, role: 'couple' } } },
      select: RECIPIENT,
      orderBy: { id: 'asc' },
    });
    if (couple.length > 0) return couple.map(toAddressee);
    const owners = await this.db.user.findMany({
      where: {
        studioMemberships: {
          some: {
            role: 'owner',
            studio: { weddingLinks: { some: { weddingId, unlinkedAt: null } } },
          },
        },
      },
      select: RECIPIENT,
      orderBy: { id: 'asc' },
    });
    return owners.map(toAddressee);
  }

  private message(
    to: Addressee,
    letter: PrivacyLetter,
    path: string,
    values: (locale: Locale) => Record<string, string>,
  ) {
    const strings = (mailStrings(to.locale) as Strings).privacy[letter];
    const brandName = this.config.brand.name;
    const all = { brand: brandName, ...values(to.locale) };
    const subject = fill(strings.subject, all);
    const { html, text } = renderEmail({
      locale: to.locale,
      brandName,
      subject,
      heading: fill(strings.heading, all),
      paragraphs: [fill(strings.body, all)],
      action: { label: strings.action, url: new URL(path, this.config.webOrigin).toString() },
      note: fill(strings.note, all),
    });
    return { to: to.email, subject, html, text };
  }

  async enqueue(
    to: Addressee,
    letter: PrivacyLetter,
    path: string,
    values: (locale: Locale) => Record<string, string> = () => ({}),
  ): Promise<void> {
    await this.mailer.enqueue(this.message(to, letter, path, values));
  }

  async sendNow(
    to: Addressee,
    letter: PrivacyLetter,
    path: string,
    values: (locale: Locale) => Record<string, string>,
    idempotencyKey: string,
  ): Promise<string> {
    return this.mailer.sendNow({ ...this.message(to, letter, path, values), idempotencyKey });
  }
}

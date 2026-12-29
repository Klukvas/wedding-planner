import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import type { Locale } from '@wp/config/locales';
import type { AppConfig } from '../config/env.js';
import { JobRegistry } from '../infra/job-registry.js';
import { Queues } from '../infra/queues.js';
import { Sealer } from '../infra/sealer.js';
import { CONFIG } from '../infra/tokens.js';
import {
  MAIL,
  MailRateLimited,
  MailOutcomeUnknown,
  type MailMessage,
  type MailProvider,
} from '../providers/mail/mail.js';
import { renderEmail } from './layout.js';
import { fill, mailStrings } from './messages.js';
import {
  studioCoupleNoticeEmail,
  studioInviteEmail,
  teamInviteEmail,
  type StudioCoupleNoticeData,
  type StudioInviteData,
  type TeamInviteData,
} from './templates.js';

export type SimpleTemplate = 'verifyEmail' | 'resetPassword';

const JOB = 'send';
const DIRECT_TRIES = 4;
const DIRECT_WAIT_MS = 5_000;

@Injectable()
export class Mailer implements OnModuleInit {
  private readonly sealer: Sealer;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(MAIL) private readonly provider: MailProvider,
    private readonly queues: Queues,
    private readonly registry: JobRegistry,
  ) {
    this.sealer = new Sealer(config.appSecret);
  }

  onModuleInit(): void {
    this.registry.register('mail', JOB, async (data) => {
      const message = this.sealer.open<MailMessage>((data as { sealed: string }).sealed);
      try {
        return await this.provider.send(message);
      } catch (error) {
        if (error instanceof MailOutcomeUnknown) throw new UnrecoverableError(error.message);
        throw error;
      }
    });
  }

  /**
   * The payload is encrypted because it usually carries a secret link. The idempotency key is
   * fixed here, so every retry of the job presents the same one to the provider.
   */
  async enqueue(message: MailMessage): Promise<void> {
    const keyed = { ...message, idempotencyKey: message.idempotencyKey ?? randomUUID() };
    await this.queues.add('mail', JOB, { sealed: this.sealer.seal(keyed) });
  }

  /** For callers that must know the message left, such as scheduled scans under a lease. */
  async sendNow(message: MailMessage): Promise<string> {
    const keyed = { ...message, idempotencyKey: message.idempotencyKey ?? randomUUID() };
    // Scans send outside the queue and its limiter, so they honour the provider's wait here.
    for (let tries = 1; ; tries += 1) {
      try {
        return (await this.provider.send(keyed)).id;
      } catch (error) {
        if (
          !(error instanceof MailRateLimited) ||
          error.retryAfterMs > DIRECT_WAIT_MS ||
          tries >= DIRECT_TRIES
        )
          throw error;
        await sleep(error.retryAfterMs);
      }
    }
  }

  async sendTemplate(
    template: SimpleTemplate,
    to: string,
    locale: Locale,
    values: Record<string, string> & { url: string },
  ): Promise<void> {
    const strings = mailStrings(locale)[template];
    const brandName = this.config.brand.name;
    const all = { brand: brandName, ...values };
    const subject = fill(strings.subject, all);
    const { html, text } = renderEmail({
      locale,
      brandName,
      subject,
      heading: fill(strings.heading, all),
      paragraphs: [fill(strings.body, all)],
      action: { label: fill(strings.action, all), url: values.url },
      note: fill(strings.note, all),
    });
    await this.enqueue({ to, subject, html, text });
  }

  async sendTeamInvite(to: string, locale: Locale, data: TeamInviteData): Promise<void> {
    const envelope = { locale, brandName: this.config.brand.name };
    await this.enqueue({ to, ...teamInviteEmail(envelope, data) });
  }

  async sendStudioCoupleNotice(
    to: string,
    locale: Locale,
    data: StudioCoupleNoticeData,
  ): Promise<void> {
    const envelope = { locale, brandName: this.config.brand.name };
    await this.enqueue({ to, ...studioCoupleNoticeEmail(envelope, data) });
  }

  async sendStudioInvite(to: string, locale: Locale, data: StudioInviteData): Promise<void> {
    const envelope = { locale, brandName: this.config.brand.name };
    await this.enqueue({ to, ...studioInviteEmail(envelope, data) });
  }
}

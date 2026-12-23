/** Optional mail to the couple and their organiser: recipients, preferences, unsubscribe. */
import { Inject, Injectable } from '@nestjs/common';
import type { Locale } from '@wp/config/locales';
import type { NotificationCategory } from '@wp/core/contracts/notifications';
import type { Db } from '@wp/db';
import type { Redis } from 'ioredis';
import type { AppConfig } from '../../config/env.js';
import { NotificationLease } from '../../infra/notification-lease.js';
import { Sealer } from '../../infra/sealer.js';
import { CONFIG, DB, REDIS } from '../../infra/tokens.js';
import { Mailer } from '../../mail/mailer.js';
import type { RenderedEmail } from '../../mail/templates.js';
import { unsubscribeMail } from '../../mail/unsubscribe.js';
import { sendOnce, type OnceResult } from './once.js';
import { PreferencesService } from './preferences.service.js';

export interface TeamRecipient {
  userId: string;
  email: string;
  locale: Locale;
}

type Build = (
  envelope: { locale: Locale; brandName: string },
  unsubscribeUrl: string,
) => RenderedEmail;

/** Longer than the provider remembers an idempotency key. */
const SNAPSHOT_SECONDS = 2 * 86_400;

@Injectable()
export class TeamMail {
  private readonly sealer: Sealer;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly lease: NotificationLease,
    private readonly mailer: Mailer,
    private readonly preferences: PreferencesService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.sealer = new Sealer(config.appSecret);
  }

  /**
   * The couple, and the owners of the studio that runs the wedding, once their address is
   * verified. Helpers are not written to.
   */
  async recipients(weddingId: string): Promise<TeamRecipient[]> {
    const users = await this.db.user.findMany({
      where: {
        // Mail with wedding data goes only to addresses their owners confirmed.
        emailVerifiedAt: { not: null },
        OR: [
          { weddingMemberships: { some: { weddingId, role: 'couple' } } },
          {
            studioMemberships: {
              some: {
                role: 'owner',
                studio: { weddingLinks: { some: { weddingId, unlinkedAt: null } } },
              },
            },
          },
        ],
      },
      select: { id: true, email: true, locale: true },
      orderBy: { id: 'asc' },
    });
    return users.map(({ id, ...user }) => ({ userId: id, ...user }));
  }

  /** `key` names the message and its date; the recipient is appended. */
  async send(
    recipient: TeamRecipient,
    message: {
      weddingId: string;
      category: Exclude<NotificationCategory, 'all'>;
      key: (userId: string) => string;
      build: Build;
    },
  ): Promise<OnceResult> {
    const { weddingId, category } = message;
    if (!(await this.preferences.allows(recipient.userId, category))) return 'skipped';
    const unsubscribe = unsubscribeMail(this.config, {
      kind: 'user',
      userId: recipient.userId,
      category,
    });
    return sendOnce(
      this.db,
      this.lease,
      { key: message.key(recipient.userId), kind: category, weddingId },
      async (idempotencyKey) =>
        this.mailer.sendNow({
          to: recipient.email,
          ...(await this.snapshot(idempotencyKey, () =>
            message.build(
              { locale: recipient.locale, brandName: this.config.brand.name },
              unsubscribe.pageUrl,
            ),
          )),
          headers: unsubscribe.headers,
          idempotencyKey,
        }),
    );
  }

  /**
   * The provider rejects a key that comes back with another body, so the first rendering is
   * what every retry sends. Encrypted: it names guests.
   */
  private async snapshot(key: string, render: () => RenderedEmail): Promise<RenderedEmail> {
    const slot = `wp:mail-snapshot:${key}`;
    await this.redis.set(slot, this.sealer.seal(render()), 'EX', SNAPSHOT_SECONDS, 'NX');
    const stored = await this.redis.get(slot);
    return stored ? this.sealer.open<RenderedEmail>(stored) : render();
  }
}

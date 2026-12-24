/** New answers of guests, gathered into one e-mail. Never carries dietary data or messages. */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { ResponseChange } from '@wp/core/contracts/rsvp';
import { digestSlot } from '@wp/core/delivery';
import { fromDbDate, isArchived } from '@wp/core/time';
import type { Db, Wedding } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import type { AppConfig } from '../../config/env.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { CONFIG, DB, LOGGER } from '../../infra/tokens.js';
import { digestEmail, type DigestLine } from '../../mail/templates.js';
import { PreferencesService } from './preferences.service.js';
import { TeamMail, type TeamRecipient } from './team-mail.js';

/** Also how far back the first digest looks. */
const WINDOW_DAYS = 7;

const prefix = (weddingId: string, userId: string) => `digest:${weddingId}:${userId}:`;

@Injectable()
export class DigestService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly cron: CronRegistry,
    private readonly team: TeamMail,
    private readonly preferences: PreferencesService,
  ) {}

  onModuleInit(): void {
    this.cron.register('answer-digest', (now, signal) => this.scan(now, signal));
  }

  async scan(now: Date, signal?: AbortSignal): Promise<void> {
    const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
    const weddings = await this.db.wedding.findMany({
      where: { revisions: { some: { actorType: 'guest', createdAt: { gt: since, lte: now } } } },
    });
    for (const wedding of weddings) {
      if (signal?.aborted) return;
      if (isArchived(fromDbDate(wedding.date), wedding.timezone, now)) continue;
      for (const recipient of await this.team.recipients(wedding.id)) {
        try {
          await this.digest(wedding, recipient, now);
        } catch (error) {
          this.logger.error({ err: error, weddingId: wedding.id }, 'Digest was not sent');
        }
      }
    }
  }

  private async digest(wedding: Wedding, recipient: TeamRecipient, now: Date): Promise<void> {
    const preferences = await this.preferences.get(recipient.userId);
    if (!preferences.all || !preferences.digest) return;
    const slot = digestSlot(now, wedding.timezone, preferences.digestFrequency);
    if (!slot) return;
    const last = await this.db.notificationLog.findFirst({
      where: {
        weddingId: wedding.id,
        status: 'sent',
        key: { startsWith: prefix(wedding.id, recipient.userId) },
      },
      orderBy: { sentAt: 'desc' },
    });
    const from = last
      ? new Date(Number(last.key.slice(last.key.lastIndexOf(':') + 1)))
      : new Date(slot.getTime() - WINDOW_DAYS * 86_400_000);
    if (slot <= from) return;
    const households = await this.lines(wedding.id, from, slot);
    if (households.length === 0) return;
    const result = await this.team.send(recipient, {
      weddingId: wedding.id,
      category: 'digest',
      key: (userId) => `${prefix(wedding.id, userId)}${slot.getTime()}`,
      build: (envelope, unsubscribeUrl) =>
        digestEmail(envelope, {
          households,
          url: `${this.config.webOrigin}/app/w/${wedding.id}/overview`,
          unsubscribeUrl,
        }),
    });
    if (result === 'sent') {
      await this.db.weddingMember.updateMany({
        where: { weddingId: wedding.id, userId: recipient.userId },
        data: { lastDigestAt: slot },
      });
    }
  }

  private async lines(weddingId: string, from: Date, to: Date): Promise<DigestLine[]> {
    const revisions = await this.db.responseRevision.findMany({
      where: { weddingId, actorType: 'guest', createdAt: { gt: from, lte: to } },
      orderBy: { seq: 'asc' },
    });
    const fields = new Map<string, Set<ResponseChange['field']>>();
    // Who each family's answers were about, so people split off since are still counted.
    const answeredFor = new Map<string, string>();
    for (const revision of revisions) {
      const changes = revision.changes as unknown as ResponseChange[];
      for (const change of changes) {
        // Not even the fact of a dietary note belongs in a mailbox.
        if (change.field === 'dietary') continue;
        const known = fields.get(revision.householdId) ?? new Set();
        fields.set(revision.householdId, known.add(change.field));
        if (change.guestId) answeredFor.set(change.guestId, revision.householdId);
      }
    }
    const households = await this.db.household.findMany({
      where: { id: { in: [...fields.keys()] }, deletedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const guests = await this.db.guest.findMany({
      where: {
        weddingId,
        deletedAt: null,
        OR: [{ householdId: { in: [...fields.keys()] } }, { id: { in: [...answeredFor.keys()] } }],
      },
      include: { responses: true },
    });
    // Once each: under the family they are in now if it reports, else the one that answered.
    const reportedIn = (guest: (typeof guests)[number]) =>
      fields.has(guest.householdId) ? guest.householdId : answeredFor.get(guest.id);
    return households.map((household) => {
      const answered = guests
        .filter((g) => reportedIn(g) === household.id)
        .map((g) => g.responses.map((r) => r.status));
      const yes = answered.filter((s) => s.includes('attending')).length;
      const no = answered.filter((s) => !s.includes('attending') && s.includes('declined')).length;
      const changed = fields.get(household.id)!;
      const kind =
        changed.has('status') && yes + no > 0
          ? 'answers'
          : changed.has('message')
            ? 'message'
            : 'other';
      return { name: household.name, kind, yes, no };
    });
  }
}

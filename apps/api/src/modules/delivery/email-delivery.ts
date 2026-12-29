/**
 * The queued side of invitation e-mails. A job carries only the id of its DeliveryLog row, and
 * the message is built when it is sent, so a withdrawn link or an unsubscribe still counts.
 */
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Db } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import type { AppConfig } from '../../config/env.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { JobRegistry, type JobContext } from '../../infra/job-registry.js';
import { NotificationLease } from '../../infra/notification-lease.js';
import { Queues } from '../../infra/queues.js';
import { CONFIG, DB, LOGGER } from '../../infra/tokens.js';
import { Mailer } from '../../mail/mailer.js';
import { MailOutcomeUnknown, MailRateLimited } from '../../providers/mail/mail.js';
import { InvitesService } from '../invites/invites.service.js';
import { activeToken, householdMessage, openDeadline } from './household-mail.js';
import { readSite } from '../site/stored.js';

export const DELIVERY_JOB = 'delivery';
export const DELIVERY_ATTEMPTS = 5;
/** Shorter than the job's backoff in total, so a retry can take over after a crash. */
const LEASE_SECONDS = 30;
const RECOVER_AFTER_MINUTES = 10;
/** Stop dispatching stale invitations even if a delayed job beats the recovery scan. */
const GIVE_UP_AFTER_HOURS = 24;

@Injectable()
export class EmailDelivery implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly jobs: JobRegistry,
    private readonly cron: CronRegistry,
    private readonly queues: Queues,
    private readonly lease: NotificationLease,
    private readonly mailer: Mailer,
    private readonly invites: InvitesService,
  ) {}

  onModuleInit(): void {
    this.jobs.register('mail', DELIVERY_JOB, (data, context) =>
      this.deliver((data as { deliveryId: string }).deliveryId, context),
    );
    this.cron.register('delivery-recover', (now) => this.recover(now));
  }

  /** A queue outage is not the caller's problem: the rows stay and the scan picks them up. */
  async enqueue(deliveryIds: readonly string[]): Promise<void> {
    try {
      for (const deliveryId of deliveryIds) {
        await this.queues.add(
          'mail',
          DELIVERY_JOB,
          { deliveryId },
          { jobId: `delivery-${deliveryId}`, attempts: DELIVERY_ATTEMPTS },
        );
      }
    } catch (error) {
      this.logger.error({ err: error }, 'E-mails left for the recovery scan');
    }
  }

  private fail(id: string, errorCode: string) {
    return this.db.deliveryLog.updateMany({
      where: { id, status: 'queued' },
      data: { status: 'failed', errorCode },
    });
  }

  async deliver(id: string, { attempt }: Pick<JobContext, 'attempt'>): Promise<void> {
    const log = await this.db.deliveryLog.findUnique({
      where: { id },
      include: { household: { include: { wedding: true, inviteTokens: true } } },
    });
    if (!log || log.status !== 'queued') return;
    const { household } = log;
    const key = `delivery:${id}`;
    const claimed = await this.db.notificationLog.findUnique({ where: { key } });
    if (claimed?.status !== 'sent') {
      if (Date.now() - log.createdAt.getTime() >= GIVE_UP_AFTER_HOURS * 3_600_000) {
        return void (await this.fail(id, 'expired'));
      }
      const token = activeToken(household.inviteTokens);
      const url = token && this.invites.linkFor(token);
      const { email } = household;
      if (household.deletedAt || !email) return void (await this.fail(id, 'recipient_gone'));
      if (household.emailOptOutAt) return void (await this.fail(id, 'opted_out'));
      if (!url) return void (await this.fail(id, 'link_revoked'));
      if (log.purpose === 'reminder' && household.respondedAt) {
        return void (await this.fail(id, 'answered'));
      }
      if (
        log.purpose === 'reminder' &&
        !openDeadline(household.wedding) &&
        household.wedding.rsvpDeadline
      ) {
        return void (await this.fail(id, 'deadline_passed'));
      }
      const message = householdMessage(
        this.config,
        household.wedding,
        { ...household, email },
        url,
        log.purpose,
        readSite(
          await this.db.weddingSite.findUnique({ where: { weddingId: household.weddingId } }),
        ).texts,
      );
      try {
        const sent = await this.lease.runOnce(
          { key, kind: 'delivery', weddingId: log.weddingId },
          (idempotencyKey) => this.mailer.sendNow({ ...message, idempotencyKey }),
          LEASE_SECONDS,
        );
        // Somebody else holds the lease; try again later instead of claiming success.
        if (!sent) throw new Error('Delivery is already in progress');
      } catch (error) {
        if (error instanceof MailOutcomeUnknown) return void (await this.fail(id, 'send_failed'));
        const later = error instanceof MailRateLimited;
        if (!later && attempt >= DELIVERY_ATTEMPTS) await this.fail(id, 'send_failed');
        throw error;
      }
    }
    await this.db.$transaction([
      this.db.deliveryLog.updateMany({
        where: { id, status: 'queued' },
        data: { status: 'sent', errorCode: null },
      }),
      ...(log.purpose === 'invitation'
        ? [
            this.db.household.updateMany({
              where: { id: log.householdId },
              data: { sentAt: new Date() },
            }),
          ]
        : []),
    ]);
  }

  /** Rows whose job was lost: a queue outage, or a worker that died past its retries. */
  async recover(now: Date): Promise<void> {
    await this.db.deliveryLog.updateMany({
      where: {
        channel: 'email',
        status: 'queued',
        createdAt: { lte: new Date(now.getTime() - GIVE_UP_AFTER_HOURS * 3_600_000) },
      },
      data: { status: 'failed', errorCode: 'expired' },
    });
    const stuck = await this.db.deliveryLog.findMany({
      where: {
        channel: 'email',
        status: 'queued',
        createdAt: { lt: new Date(now.getTime() - RECOVER_AFTER_MINUTES * 60_000) },
      },
      select: { id: true },
      take: 500,
    });
    await this.enqueue(stuck.map((row) => row.id));
  }
}

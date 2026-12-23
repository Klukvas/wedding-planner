/**
 * Reply reminders, 14 and 3 days before the deadline at 10:00 wedding time: households with an
 * address get an e-mail, the rest are listed for the couple with ready messenger links.
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { ReminderBoardDto } from '@wp/core/contracts/reminders';
import { isMailDaytime } from '@wp/core/delivery';
import {
  addDays,
  dueReminder,
  fromDbDate,
  isArchived,
  isDeadlinePassed,
  reminderSchedule,
  toDbDate,
  todayIn,
  type LocalDate,
  type Reminder,
} from '@wp/core/time';
import type { Db, Prisma, Wedding } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import type { AppConfig } from '../../config/env.js';
import { CronRegistry } from '../../infra/cron-registry.js';
import { NotificationLease } from '../../infra/notification-lease.js';
import { CONFIG, DB, LOGGER } from '../../infra/tokens.js';
import { Mailer } from '../../mail/mailer.js';
import { deadlineEmail } from '../../mail/templates.js';
import {
  activeToken,
  householdLocale,
  householdMessage,
  householdShare,
} from '../delivery/household-mail.js';
import { reminderKey } from './reminder-keys.js';
import type { Caller } from '../guests/guests.service.js';
import { InvitesService, linkVisibility } from '../invites/invites.service.js';
import { sendOnce } from '../notifications/once.js';
import { TeamMail } from '../notifications/team-mail.js';

/** Invited and silent. */
const unanswered = (weddingId: string) =>
  ({
    weddingId,
    deletedAt: null,
    respondedAt: null,
    eventInvites: { some: {} },
    OR: [{ sentAt: { not: null } }, { firstOpenedAt: { not: null } }],
    inviteTokens: { some: { revokedAt: null } },
  }) satisfies Prisma.HouseholdWhereInput;

/** Of those, the ones still willing to get mail from us. */
const mailable = (weddingId: string) => ({ ...unanswered(weddingId), emailOptOutAt: null });

/** The same for every retry, so a message sent twice is logged once. */
const logId = (key: string) => `rem-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;

@Injectable()
export class RemindersService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly cron: CronRegistry,
    private readonly lease: NotificationLease,
    private readonly mailer: Mailer,
    private readonly invites: InvitesService,
    private readonly team: TeamMail,
  ) {}

  onModuleInit(): void {
    this.cron.register('rsvp-reminders', (now, signal) => this.scan(now, signal));
  }

  async scan(now: Date, signal?: AbortSignal): Promise<void> {
    const today = todayIn('UTC', now);
    const horizon = Math.max(...LIMITS.reminderDaysBeforeDeadline) + 1;
    const weddings = await this.db.wedding.findMany({
      where: {
        rsvpDeadline: {
          gte: toDbDate(addDays(today, -1)),
          lte: toDbDate(addDays(today, horizon)),
        },
        rsvpDeadlineSetAt: { not: null },
      },
    });
    for (const wedding of weddings) {
      if (signal?.aborted) return;
      try {
        await this.remindWedding(wedding, now, signal);
      } catch (error) {
        this.logger.error({ err: error, weddingId: wedding.id }, 'Reminders failed');
      }
    }
  }

  private async remindWedding(wedding: Wedding, now: Date, signal?: AbortSignal): Promise<void> {
    const deadline = fromDbDate(wedding.rsvpDeadline!);
    const { timezone } = wedding;
    if (isArchived(fromDbDate(wedding.date), timezone, now)) return;
    if (!isMailDaytime(now, timezone)) return;
    // Without a single verified address behind the wedding nothing is mailed in its name.
    if ((await this.team.recipients(wedding.id)).length === 0) return;

    const households = await this.db.household.findMany({
      where: unanswered(wedding.id),
      include: { inviteTokens: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const due = households.flatMap((household) => {
      const invited = household.sentAt ?? household.firstOpenedAt;
      const reminder = dueReminder(deadline, timezone, wedding.rsvpDeadlineSetAt!, invited, now);
      return reminder ? [{ household, reminder }] : [];
    });
    if (due.length === 0) return;

    for (const { household, reminder } of due) {
      if (signal?.aborted) return;
      if (!household.email || household.emailOptOutAt) continue;
      try {
        await this.remindHousehold(wedding, household.id, deadline, reminder, now);
      } catch (error) {
        this.logger.error({ err: error, weddingId: wedding.id }, 'Reminder was not sent');
      }
    }
    await this.tellTeam(wedding, deadline, due);
  }

  private async remindHousehold(
    wedding: Wedding,
    householdId: string,
    deadline: LocalDate,
    reminder: Reminder,
    now: Date,
  ): Promise<void> {
    const key = reminderKey(householdId, deadline, reminder);
    const record = async (status: 'sent' | 'failed', inviteTokenId: string) => {
      const data = {
        weddingId: wedding.id,
        householdId,
        inviteTokenId,
        channel: 'email' as const,
        purpose: 'reminder' as const,
        status,
        errorCode: status === 'failed' ? 'send_failed' : null,
      };
      await this.db.deliveryLog.upsert({
        where: { id: logId(key) },
        create: { id: logId(key), createdAt: now, ...data },
        update: data,
      });
    };
    let attempted: string | undefined;
    try {
      await sendOnce(
        this.db,
        this.lease,
        { key, kind: 'reminder', weddingId: wedding.id },
        async (idempotencyKey) => {
          // Read again at the last moment: the family may have just answered.
          const household = await this.db.household.findFirst({
            where: { ...mailable(wedding.id), id: householdId },
            include: { inviteTokens: true },
          });
          const token = household && activeToken(household.inviteTokens);
          const url = token && this.invites.linkFor(token);
          if (!household?.email || !token || !url) return;
          attempted = token.id;
          const message = householdMessage(
            this.config,
            wedding,
            { ...household, email: household.email },
            url,
            'reminder',
          );
          const id = await this.mailer.sendNow({ ...message, idempotencyKey });
          await record('sent', token.id);
          return id;
        },
      );
    } catch (error) {
      if (attempted) await record('failed', attempted);
      throw error;
    }
  }

  /** One message per date: the deadline is close, and here is who is left to remind. */
  private async tellTeam(
    wedding: Wedding,
    deadline: LocalDate,
    due: { household: { id: string }; reminder: Reminder }[],
  ): Promise<void> {
    const { reminder } = due[0]!;
    const emailed = await this.db.deliveryLog.count({
      where: {
        id: { in: due.map((d) => logId(reminderKey(d.household.id, deadline, d.reminder))) },
        status: 'sent',
      },
    });
    for (const recipient of await this.team.recipients(wedding.id)) {
      try {
        await this.team.send(recipient, {
          weddingId: wedding.id,
          category: 'deadline',
          key: (userId) => `deadline:${wedding.id}:${deadline}:${reminder.daysBefore}:${userId}`,
          build: (envelope, unsubscribeUrl) =>
            deadlineEmail(envelope, {
              couple: `${wedding.partner1Name} & ${wedding.partner2Name}`,
              deadline,
              unanswered: due.length,
              emailed,
              url: `${this.config.webOrigin}/app/w/${wedding.id}/send`,
              unsubscribeUrl,
            }),
        });
      } catch (error) {
        this.logger.error({ err: error, weddingId: wedding.id }, 'Deadline notice was not sent');
      }
    }
  }

  async board(caller: Caller, now: Date = new Date()): Promise<ReminderBoardDto> {
    const wedding = caller.context.wedding;
    const deadline = wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline);
    if (!deadline) {
      return { deadline: null, schedule: [], unanswered: 0, emailed: 0, households: [] };
    }
    const schedule = reminderSchedule(deadline, wedding.timezone);
    // Deliveries since the latest date reached count as "already reminded".
    const since = isDeadlinePassed(deadline, wedding.timezone, now)
      ? undefined
      : schedule.filter((r) => r.at <= now).sort((a, b) => b.at.getTime() - a.at.getTime())[0]?.at;
    const households = await this.db.household.findMany({
      where: unanswered(wedding.id),
      include: {
        inviteTokens: true,
        guests: { where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }] },
        deliveries: {
          where: { purpose: 'reminder' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const show = linkVisibility(caller);
    let emailed = 0;
    const listed: ReminderBoardDto['households'] = [];
    for (const household of households) {
      const recent = household.deliveries.filter((d) => !since || d.createdAt >= since);
      const email = recent.find((d) => d.channel === 'email');
      if (email?.status === 'sent') emailed += 1;
      if (email?.status === 'sent') continue;
      const reason = !household.email
        ? 'no_email'
        : household.emailOptOutAt
          ? 'opted_out'
          : email?.status === 'failed'
            ? 'email_failed'
            : 'not_emailed';
      const token = activeToken(household.inviteTokens);
      const url = show.url && token ? this.invites.linkFor(token) : null;
      const share = url ? householdShare(wedding, household, url, 'reminder') : null;
      const done = recent.find((d) => d.status === 'sent' || d.status === 'marked');
      listed.push({
        householdId: household.id,
        name: household.name,
        guestNames: household.guests.map((g) => `${g.firstName} ${g.lastName}`.trim()),
        locale: householdLocale(household, wedding),
        reason,
        remindedAt: done?.createdAt.toISOString() ?? null,
        phoneE164: show.contacts ? household.phoneE164 : null,
        url,
        text: share?.text ?? null,
        links: share?.links ?? null,
      });
    }
    return {
      deadline,
      schedule: schedule.map((r) => ({
        daysBefore: r.daysBefore,
        date: r.date,
        at: r.at.toISOString(),
        reached: r.at <= now,
      })),
      unanswered: households.length,
      emailed,
      households: listed,
    };
  }
}

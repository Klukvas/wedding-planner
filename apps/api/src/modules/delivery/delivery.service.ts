import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  BulkMarkResultDto,
  bulkMarkSentSchema,
  DeliveryHistoryDto,
  deliveryHistoryQuerySchema,
  SendBoardDto,
  sendBoardQuerySchema,
  SendEmailResultDto,
  sendEmailSchema,
  SendFilter,
  SendRowDto,
  SkipReason,
} from '@wp/core/contracts/delivery';
import { AppError } from '@wp/core/errors';
import type { Db, Prisma } from '@wp/db';
import type { z } from 'zod';
import { ActivityLog } from '../../infra/activity-log.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { DB } from '../../infra/tokens.js';
import { lockHouseholds, lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { userActor } from '../guests/actor.js';
import type { Caller } from '../guests/guests.service.js';
import { linkStatus } from '../guests/household-view.js';
import { InvitesService, linkVisibility } from '../invites/invites.service.js';
import { activeToken, householdLocale, householdShare, openDeadline } from './household-mail.js';
import { EmailDelivery } from './email-delivery.js';
import { readSite } from '../site/stored.js';

/** A second click or a retried request within this time sends nothing again. */
export const EMAIL_RESEND_MINUTES = 10;
/** Keeps a wedding from being used as a bulk mailer. */
export const EMAILS_PER_DAY = 3000;

const FILTERS: Record<SendFilter, (row: SendRowDto) => boolean> = {
  all: () => true,
  not_sent: (row) => !row.sentAt,
  sent: (row) => Boolean(row.sentAt),
  opened: (row) => Boolean(row.firstOpenedAt),
  answered: (row) => Boolean(row.respondedAt),
};

const iso = (value: Date | null) => value?.toISOString() ?? null;

const include = {
  inviteTokens: true,
  deliveries: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
  guests: { where: { deletedAt: null }, orderBy: [{ position: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.HouseholdInclude;

@Injectable()
export class DeliveryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly activity: ActivityLog,
    private readonly limiter: RateLimiter,
    private readonly invites: InvitesService,
    private readonly email: EmailDelivery,
  ) {}

  async board(caller: Caller, query: z.output<typeof sendBoardQuerySchema>): Promise<SendBoardDto> {
    const wedding = caller.context.wedding;
    const [households, emails] = await Promise.all([
      this.db.household.findMany({
        where: { weddingId: wedding.id, deletedAt: null },
        include,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.db.deliveryLog.findMany({
        where: { weddingId: wedding.id, channel: 'email', purpose: query.purpose },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        distinct: ['householdId'],
        select: { householdId: true, status: true },
      }),
    ]);
    const emailStatus = new Map(emails.map((e) => [e.householdId, e.status]));
    const texts = readSite(
      await this.db.weddingSite.findUnique({ where: { weddingId: wedding.id } }),
    ).texts;
    const show = linkVisibility(caller);
    const rows: SendRowDto[] = households.map((household) => {
      const token = activeToken(household.inviteTokens);
      const url = show.url && token ? this.invites.linkFor(token) : null;
      const share = url ? householdShare(wedding, household, url, query.purpose, texts) : null;
      const last = household.deliveries[0];
      return {
        householdId: household.id,
        name: household.name,
        guestNames: household.guests.map((g) => `${g.firstName} ${g.lastName}`.trim()),
        preferredLocale: household.preferredLocale,
        locale: householdLocale(household, wedding),
        linkStatus: linkStatus(household.inviteTokens),
        sentAt: iso(household.sentAt),
        firstOpenedAt: iso(household.firstOpenedAt),
        lastOpenedAt: iso(household.lastOpenedAt),
        respondedAt: iso(household.respondedAt),
        phoneE164: show.contacts ? household.phoneE164 : null,
        email: show.contacts ? household.email : null,
        emailOptedOut: Boolean(household.emailOptOutAt),
        emailStatus: emailStatus.get(household.id) ?? null,
        lastDelivery: last
          ? {
              channel: last.channel,
              purpose: last.purpose,
              status: last.status,
              createdAt: last.createdAt.toISOString(),
            }
          : null,
        url,
        text: share?.text ?? null,
        links: share?.links ?? null,
      };
    });
    const counts = Object.fromEntries(
      Object.entries(FILTERS).map(([key, match]) => [key, rows.filter(match).length]),
    ) as SendBoardDto['counts'];
    return {
      filter: query.filter,
      purpose: query.purpose,
      counts,
      households: rows.filter(FILTERS[query.filter]),
    };
  }

  /** Locks the named households; an unknown or foreign one is a 404. */
  private async lockOwn(tx: Tx, weddingId: string, householdIds: string[]) {
    await lockHouseholds(tx, householdIds);
    const households = await tx.household.findMany({
      where: { id: { in: householdIds }, weddingId, deletedAt: null },
      include: { inviteTokens: true },
    });
    if (households.length !== householdIds.length) throw new AppError('not_found');
    return households;
  }

  async markSent(
    { context, session }: Caller,
    input: z.output<typeof bulkMarkSentSchema>,
  ): Promise<BulkMarkResultDto> {
    const weddingId = context.wedding.id;
    return transact(
      this.db,
      async (tx) => {
        const households = await this.lockOwn(tx, weddingId, input.householdIds);
        const skipped: BulkMarkResultDto['skipped'] = [];
        const marked: { householdId: string; inviteTokenId: string }[] = [];
        for (const household of households) {
          // Revoking was deliberate; only an explicit new link may replace it.
          if (linkStatus(household.inviteTokens) === 'revoked') {
            skipped.push({ householdId: household.id, reason: 'revoked' });
            continue;
          }
          const inviteTokenId = await this.invites.activeOrNew(tx, weddingId, household.id);
          marked.push({ householdId: household.id, inviteTokenId });
        }
        await tx.deliveryLog.createMany({
          data: marked.map((entry) => ({
            ...entry,
            weddingId,
            channel: input.channel,
            purpose: input.purpose,
            status: 'marked' as const,
            actorUserId: session.user.id,
          })),
        });
        if (input.purpose === 'invitation') {
          await tx.household.updateMany({
            where: { id: { in: marked.map((m) => m.householdId) } },
            data: { sentAt: new Date() },
          });
        }
        return { marked: marked.length, skipped };
      },
      { timeout: 30_000 },
    );
  }

  async sendEmails(
    { context, session }: Caller,
    input: z.output<typeof sendEmailSchema>,
  ): Promise<SendEmailResultDto> {
    const weddingId = context.wedding.id;
    // An address nobody proved to own must not send mail in the product's name.
    if (!session.user.emailVerifiedAt) throw new AppError('email_not_verified');
    const over =
      input.purpose === 'reminder' &&
      Boolean(context.wedding.rsvpDeadline) &&
      !openDeadline(context.wedding);
    await this.limiter.attempt([
      { key: `delivery-email:${weddingId}`, windowSeconds: 3600, maxAttempts: 30 },
    ]);
    const { queued, skipped } = await transact(
      this.db,
      async (tx) => {
        // The wedding row serializes the daily count.
        await lockWedding(tx, weddingId);
        const households = await this.lockOwn(tx, weddingId, input.householdIds);
        const busy = await tx.deliveryLog.findMany({
          where: {
            householdId: { in: input.householdIds },
            channel: 'email',
            purpose: input.purpose,
            OR: [
              { status: 'queued' },
              {
                status: 'sent',
                createdAt: { gt: new Date(Date.now() - EMAIL_RESEND_MINUTES * 60_000) },
              },
            ],
          },
          select: { householdId: true },
        });
        const waiting = new Set(busy.map((row) => row.householdId));
        const skipped: SendEmailResultDto['skipped'] = [];
        const queued: string[] = [];
        for (const household of households) {
          const skip = (reason: SkipReason) => skipped.push({ householdId: household.id, reason });
          if (over) skip('deadline_passed');
          else if (!household.email) skip('no_email');
          else if (household.emailOptOutAt) skip('opted_out');
          else if (linkStatus(household.inviteTokens) === 'revoked') skip('revoked');
          else if (input.purpose === 'reminder' && household.respondedAt) skip('answered');
          else if (waiting.has(household.id)) skip('already_queued');
          else {
            const inviteTokenId = await this.invites.activeOrNew(tx, weddingId, household.id);
            const id = randomUUID();
            queued.push(id);
            await tx.deliveryLog.create({
              data: {
                id,
                weddingId,
                householdId: household.id,
                inviteTokenId,
                channel: 'email',
                purpose: input.purpose,
                status: 'queued',
                locale: householdLocale(household, context.wedding),
                actorUserId: session.user.id,
              },
            });
          }
        }
        const today = await tx.deliveryLog.count({
          where: {
            weddingId,
            channel: 'email',
            createdAt: { gt: new Date(Date.now() - 86_400_000) },
          },
        });
        if (today > EMAILS_PER_DAY) {
          throw new AppError('rate_limited', 'Daily e-mail limit reached', { retryAfter: 3600 });
        }
        if (queued.length > 0) {
          await this.activity.record(
            {
              weddingId,
              actor: userActor(session),
              action: 'delivery.email_queued',
              entityType: 'wedding',
              entityId: weddingId,
              meta: { households: queued.length, purpose: input.purpose },
            },
            tx,
          );
        }
        return { queued, skipped };
      },
      { timeout: 30_000 },
    );
    await this.email.enqueue(queued);
    return { queued: queued.length, skipped };
  }

  async history(
    weddingId: string,
    query: z.output<typeof deliveryHistoryQuerySchema>,
  ): Promise<DeliveryHistoryDto> {
    if (query.before) {
      const known = await this.db.deliveryLog.count({ where: { id: query.before, weddingId } });
      if (!known) throw new AppError('not_found');
    }
    const rows = await this.db.deliveryLog.findMany({
      where: { weddingId, householdId: query.householdId },
      include: { household: { select: { name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
      ...(query.before ? { cursor: { id: query.before }, skip: 1 } : {}),
    });
    const entries = rows.slice(0, query.limit);
    const users = await this.db.user.findMany({
      where: { id: { in: entries.flatMap((e) => (e.actorUserId ? [e.actorUserId] : [])) } },
      select: { id: true, name: true },
    });
    return {
      entries: entries.map((row) => ({
        id: row.id,
        householdId: row.householdId,
        householdName: row.household.name,
        channel: row.channel,
        purpose: row.purpose,
        status: row.status,
        locale: row.locale,
        errorCode: row.errorCode,
        createdAt: row.createdAt.toISOString(),
        byName: users.find((u) => u.id === row.actorUserId)?.name ?? null,
      })),
      nextBefore: rows.length > query.limit ? entries.at(-1)!.id : null,
    };
  }
}

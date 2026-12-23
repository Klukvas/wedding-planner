/**
 * Read-only links to the day plan. The token is derived from the share and a server key, so it
 * can be copied again while only its hash is stored; revoking closes it for good.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  createShareSchema,
  PublicTimelineDto,
  TimelineShareDto,
} from '@wp/core/contracts/timeline';
import type { LocalizedText } from '@wp/core/contracts/events';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { sortSchedule } from '@wp/core/timeline';
import { fromDbDate } from '@wp/core/time';
import { deriveLinkToken, hashToken, LINK_TOKEN_PATTERN } from '@wp/core/tokens';
import type { Db, TimelineShare } from '@wp/db';
import type { z } from 'zod';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockWedding, transact } from '../../infra/transaction.js';
import { userActor } from '../guests/actor.js';
import { weddingBrand } from '../studios/brand.js';
import type { Caller } from './timeline.service.js';
import { entry, EVENT_ORDER, zoneOf } from './view.js';

export const MAX_ACTIVE_SHARES = 20;

@Injectable()
export class SharesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
  ) {}

  private url(share: TimelineShare): string | null {
    const { inviteKeyring, webOrigin } = this.config;
    // A key that was retired takes its links with it.
    if (!inviteKeyring.keys.has(share.keyVersion)) return null;
    const token = deriveLinkToken(
      inviteKeyring,
      'timeline',
      share.id,
      share.generation,
      share.keyVersion,
    );
    return `${webOrigin}/t/${token}`;
  }

  private dto(share: TimelineShare, withUrl: boolean): TimelineShareDto {
    return {
      id: share.id,
      eventId: share.eventId,
      label: share.label,
      url: withUrl && !share.revokedAt ? this.url(share) : null,
      createdAt: share.createdAt.toISOString(),
      revokedAt: share.revokedAt?.toISOString() ?? null,
    };
  }

  /** The address is a key to the plan, so only those who may hand it out get it. */
  async list({ context }: Caller): Promise<TimelineShareDto[]> {
    const shares = await this.db.timelineShare.findMany({
      where: { weddingId: context.wedding.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    const withUrl = can(context.facts, 'timeline', 'write');
    return shares.map((share) => this.dto(share, withUrl));
  }

  async create(
    { context, session }: Caller,
    { label, eventId }: z.output<typeof createShareSchema>,
  ): Promise<TimelineShareDto> {
    const weddingId = context.wedding.id;
    await this.plans.assertFeature(weddingId, 'timeline');
    const { inviteKeyring } = this.config;
    const id = randomUUID();
    const keyVersion = inviteKeyring.currentVersion;
    const token = deriveLinkToken(inviteKeyring, 'timeline', id, 1, keyVersion);
    const share = await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      if (eventId && !(await tx.event.count({ where: { id: eventId, weddingId } }))) {
        throw new AppError('not_found');
      }
      const active = await tx.timelineShare.count({ where: { weddingId, revokedAt: null } });
      if (active >= MAX_ACTIVE_SHARES) {
        throw new AppError('limit_reached', 'Limit reached', {
          name: 'timelineShares',
          limit: MAX_ACTIVE_SHARES,
        });
      }
      const created = await tx.timelineShare.create({
        data: {
          id,
          weddingId,
          eventId: eventId ?? null,
          label,
          keyVersion,
          tokenHash: hashToken(token),
        },
      });
      await this.activity.record(
        {
          weddingId,
          actor: userActor(session),
          action: 'timeline_share.created',
          entityType: 'timeline_share',
          entityId: id,
        },
        tx,
      );
      return created;
    });
    return this.dto(share, true);
  }

  /** Taking a link away never needs the plan that made it. */
  async revoke({ context, session }: Caller, shareId: string): Promise<void> {
    const weddingId = context.wedding.id;
    const share = await this.db.timelineShare.findFirst({ where: { id: shareId, weddingId } });
    if (!share) throw new AppError('not_found');
    if (share.revokedAt) return;
    await this.db.timelineShare.update({
      where: { id: share.id },
      data: { revokedAt: new Date() },
    });
    await this.activity.record({
      weddingId,
      actor: userActor(session),
      action: 'timeline_share.revoked',
      entityType: 'timeline_share',
      entityId: share.id,
    });
  }

  async open(token: string): Promise<PublicTimelineDto> {
    if (!LINK_TOKEN_PATTERN.test(token)) throw new AppError('not_found');
    const share = await this.db.timelineShare.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { wedding: true },
    });
    if (!share) throw new AppError('not_found');
    if (share.revokedAt) throw new AppError('link_revoked');
    const { wedding } = share;
    const events = await this.db.event.findMany({
      where: { weddingId: wedding.id, ...(share.eventId ? { id: share.eventId } : {}) },
      orderBy: [...EVENT_ORDER],
    });
    const items = await this.db.timelineItem.findMany({
      where: { weddingId: wedding.id, eventId: { in: events.map((e) => e.id) } },
    });
    const { db, plans, config } = this;
    return {
      brand: await weddingBrand({ db, plans, config }, wedding.id),
      partner1Name: wedding.partner1Name,
      partner2Name: wedding.partner2Name,
      locales: wedding.locales,
      defaultLocale: wedding.defaultLocale,
      events: events.map((event) => ({
        kind: event.kind,
        title: event.title as LocalizedText | null,
        date: fromDbDate(event.date),
        zone: zoneOf(event, wedding.timezone, wedding.defaultLocale),
        items: sortSchedule(items.filter((i) => i.eventId === event.id)).map((item) =>
          entry(item, event, wedding.timezone),
        ),
      })),
    };
  }
}

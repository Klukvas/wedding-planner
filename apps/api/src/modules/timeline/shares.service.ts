/**
 * Read-only links to the day plan. The token is derived from the share and a server key, so it
 * can be copied again while only its hash is stored; revoking closes it for good.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateShareInput,
  RoleShareDraft,
  SharePreviewDto,
  PublicTimelineDto,
  TimelineShareDto,
} from '@wp/core/contracts/timeline';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { deriveLinkToken, hashToken, LINK_TOKEN_PATTERN } from '@wp/core/tokens';
import type { Db, TimelineShare } from '@wp/db';
import { WeddingAccessService } from '../../access/wedding-access.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { transact } from '../../infra/transaction.js';
import { visibleContacts } from './contact-view.js';
import { buildPublicTimeline } from './public-view.js';
import { shareCalendar, shareState } from './share-state.js';
import type { Caller } from './timeline.service.js';
import { timelineAccess, snapshot } from './timeline-access.js';

const cabinetFields = {
  id: true,
  eventId: true,
  role: true,
  blocks: true,
  label: true,
  generation: true,
  keyVersion: true,
  createdAt: true,
  revokedAt: true,
} as const;
type CabinetShare = Pick<TimelineShare, keyof typeof cabinetFields>;

const countedFields = (weddingId: string) => ({
  ...cabinetFields,
  _count: { select: { contacts: { where: { contact: visibleContacts(weddingId) } } } },
});

const roleHash = (token: string) => hashToken('timeline-role:' + token);

export const MAX_ACTIVE_SHARES = 20;

@Injectable()
export class SharesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
    private readonly access: WeddingAccessService,
  ) {}

  private url(share: CabinetShare): string | null {
    const { inviteKeyring, webOrigin } = this.config;
    // A retired key prevents rebuilding a URL, even for a still valid legacy link.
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

  private dto(
    share: CabinetShare,
    contactCount: number,
    calendar: Awaited<ReturnType<typeof shareCalendar>>,
    access: TimelineShareDto['access'],
    now: Date,
  ): TimelineShareDto {
    const { status, expiresAt } = shareState(
      share,
      calendar,
      contactCount,
      this.config.inviteKeyring.keys,
      now,
    );
    return {
      id: share.id,
      access,
      eventId: share.eventId,
      label: share.label,
      role: share.role,
      blocks: share.role ? share.blocks : null,
      expiresAt,
      timezone: calendar.timezone,
      status,
      contactCount,
      url: access === 'write' && status === 'active' ? this.url(share) : null,
      createdAt: share.createdAt.toISOString(),
      revokedAt: share.revokedAt?.toISOString() ?? null,
    };
  }

  async list(caller: Caller): Promise<TimelineShareDto[]> {
    const weddingId = caller.context.wedding.id;
    return this.db.$transaction(async (tx) => {
      const currentAccess = await timelineAccess(tx, this.access, caller, 'read');
      const access = can(currentAccess.facts, 'timeline', 'write')
        ? 'write'
        : can(currentAccess.facts, 'settings', 'delete')
          ? 'revoke'
          : 'read';
      const calendar = await shareCalendar(tx, weddingId);
      const query = {
        select: countedFields(weddingId),
        orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
      };
      // Bound history without ever hiding a link that can still be revoked.
      const current = await tx.timelineShare.findMany({
        ...query,
        where: { weddingId, revokedAt: null },
      });
      const history = await tx.timelineShare.findMany({
        ...query,
        where: { weddingId, revokedAt: { not: null } },
        take: 100,
      });
      const now = new Date();
      return [...current, ...history].map((share) =>
        this.dto(share, share._count.contacts, calendar, access, now),
      );
    }, snapshot);
  }

  async preview(caller: Caller, draft: RoleShareDraft): Promise<SharePreviewDto> {
    const weddingId = caller.context.wedding.id;
    return this.db.$transaction(async (db) => {
      await timelineAccess(db, this.access, caller, 'writerRead', this.plans);
      const result = await buildPublicTimeline(
        { db, plans: this.plans, config: this.config },
        weddingId,
        draft,
        new Date(),
      );
      if (result.expiresAt === null) throw new AppError('validation_failed');
      const { view, expiresAt, fingerprint } = result;
      return { view, expiresAt, fingerprint, timezone: result.calendar.timezone };
    }, snapshot);
  }

  async create({ context, session }: Caller, input: CreateShareInput): Promise<TimelineShareDto> {
    const { label, eventId, role, blocks, contactIds, requestId } = input;
    const weddingId = context.wedding.id;
    return transact(this.db, async (tx) => {
      await timelineAccess(tx, this.access, { context, session }, 'write', this.plans);
      const existing = await tx.timelineShare.findUnique({
        where: { weddingId_requestId: { weddingId, requestId } },
        select: countedFields(weddingId),
      });
      const now = new Date();
      if (existing) {
        return this.dto(
          existing,
          existing._count.contacts,
          await shareCalendar(tx, weddingId, existing.eventId),
          'write',
          now,
        );
      }
      const result = await buildPublicTimeline(
        { db: tx, plans: this.plans, config: this.config },
        weddingId,
        input,
        now,
      );
      if (result.expiresAt === null) throw new AppError('validation_failed');
      const { calendar } = result;
      const { inviteKeyring } = this.config;
      const id = randomUUID();
      const keyVersion = inviteKeyring.currentVersion;
      const token = deriveLinkToken(inviteKeyring, 'timeline', id, 1, keyVersion);
      const active = await tx.timelineShare.count({ where: { weddingId, revokedAt: null } });
      if (active >= MAX_ACTIVE_SHARES) {
        throw new AppError('limit_reached', 'Limit reached', {
          name: 'timelineShares',
          limit: MAX_ACTIVE_SHARES,
        });
      }
      const created = await tx.timelineShare.create({
        select: cabinetFields,
        data: {
          id,
          weddingId,
          requestId,
          eventId: eventId ?? null,
          label,
          keyVersion,
          role,
          blocks,
          tokenHash: roleHash(token),
          contacts: contactIds.length
            ? { createMany: { data: contactIds.map((contactId) => ({ contactId })) } }
            : undefined,
        },
      });
      await this.activity.record(
        {
          weddingId,
          actor: { type: 'user', userId: session.user.id },
          action: 'timeline_share.created',
          entityType: 'timeline_share',
          entityId: id,
          meta: { role, blocks, contactCount: contactIds.length },
        },
        tx,
      );
      return this.dto(created, contactIds.length, calendar, 'write', now);
    });
  }

  /** Taking a link away never needs the plan that made it. */
  async revoke({ context, session }: Caller, shareId: string): Promise<void> {
    const weddingId = context.wedding.id;
    await transact(this.db, async (tx) => {
      await timelineAccess(tx, this.access, { context, session }, 'revoke');
      const share = await tx.timelineShare.findFirst({
        where: { id: shareId, weddingId },
        select: { revokedAt: true },
      });
      if (!share) throw new AppError('not_found');
      if (share.revokedAt) return;
      await tx.timelineShare.update({
        where: { id: shareId, weddingId },
        data: { revokedAt: new Date() },
      });
      await this.activity.record(
        {
          weddingId,
          actor: { type: 'user', userId: session.user.id },
          action: 'timeline_share.revoked',
          entityType: 'timeline_share',
          entityId: shareId,
        },
        tx,
      );
    });
  }

  async open(token: string): Promise<PublicTimelineDto> {
    if (!LINK_TOKEN_PATTERN.test(token)) throw new AppError('not_found');
    return this.db.$transaction(async (db) => {
      const select = {
        id: true,
        weddingId: true,
        eventId: true,
        role: true,
        blocks: true,
        revokedAt: true,
        keyVersion: true,
      } as const;
      const roleLink = await db.timelineShare.findUnique({
        where: { tokenHash: roleHash(token) },
        select,
      });
      const share =
        roleLink ??
        (await db.timelineShare.findUnique({ where: { tokenHash: hashToken(token) }, select }));
      if (!share) throw new AppError('not_found');
      if (share.revokedAt) throw new AppError('link_revoked');
      if (
        (roleLink !== null) !== (share.role !== null) ||
        (share.role !== null &&
          (!share.blocks.length || !this.config.inviteKeyring.keys.has(share.keyVersion)))
      ) {
        throw new AppError('token_invalid');
      }
      const { role, eventId, blocks, weddingId } = share;
      const result = await buildPublicTimeline(
        { db, plans: this.plans, config: this.config },
        weddingId,
        role ? { role, eventId, blocks, shareId: share.id } : { role, eventId },
        new Date(),
      );
      return result.view;
    }, snapshot);
  }
}

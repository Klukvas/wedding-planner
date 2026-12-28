/** Looking at and accepting an invitation. */
import { Inject, Injectable } from '@nestjs/common';
import type { AcceptInviteDto, InvitePreviewDto } from '@wp/core/contracts/team';
import { AppError } from '@wp/core/errors';
import { fromDbDate, isActiveWedding, isArchived } from '@wp/core/time';
import { hashToken } from '@wp/core/tokens';
import type { Db, TeamInvite, User } from '@wp/db';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { requireSales } from '../../providers/payments/payments.js';
import { helperSections, OPEN } from './mapping.js';
import { lockStudio } from './studio-team.service.js';

const conflict = (reason: string, message: string) => new AppError('conflict', message, { reason });

const invalid = (reason: 'unknown' | 'used' | 'revoked' | 'expired') =>
  new AppError('token_invalid', 'The invitation no longer works', { reason });

function assertOpen(invite: TeamInvite | null): asserts invite is TeamInvite {
  if (!invite) throw invalid('unknown');
  if (invite.acceptedAt) throw invalid('used');
  if (invite.revokedAt) throw invalid('revoked');
  if (invite.expiresAt <= new Date()) throw invalid('expired');
}

const mask = (email: string) => {
  const at = email.lastIndexOf('@');
  return `${email.slice(0, 1)}***${email.slice(at)}`;
};

@Injectable()
export class InvitesAcceptService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
  ) {}

  async preview(token: string): Promise<InvitePreviewDto> {
    const invite = await this.db.teamInvite.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        invitedBy: { select: { name: true } },
        studio: { select: { name: true } },
        wedding: { select: { partner1Name: true, partner2Name: true } },
      },
    });
    assertOpen(invite);
    const { wedding } = invite;
    return {
      kind: invite.kind,
      inviterName: invite.invitedBy?.name ?? '',
      couple: wedding && `${wedding.partner1Name} & ${wedding.partner2Name}`,
      studioName: invite.studio?.name ?? null,
      email: mask(invite.email),
      sections: helperSections(invite.sections),
      expiresAt: invite.expiresAt.toISOString(),
    };
  }

  /** Only the verified owner of the invited address gets in: a forwarded link is useless. */
  async accept(user: User, token: string, studioId?: string): Promise<AcceptInviteDto> {
    const tokenHash = hashToken(token);
    const invite = await this.db.teamInvite.findUnique({ where: { tokenHash } });
    assertOpen(invite);
    if (invite.email !== user.email) throw new AppError('invite_email_mismatch');
    if (!user.emailVerifiedAt) throw new AppError('email_not_verified');

    switch (invite.kind) {
      case 'studio_member':
        return this.joinStudio(user, invite);
      case 'studio_link':
        requireSales(this.config.payments.driver);
        return this.linkStudio(user, invite, await this.chooseStudio(user.id, studioId));
      default:
        return this.joinWedding(user, invite, invite.kind);
    }
  }

  /**
   * Marks the invitation used; of two parallel acceptances one finds it taken. Called after the
   * other locks, and rolled back with everything else when a later rule refuses.
   */
  private async claim(tx: Tx, user: User, invite: TeamInvite): Promise<void> {
    const { count } = await tx.teamInvite.updateMany({
      where: { ...OPEN, id: invite.id, tokenHash: invite.tokenHash, expiresAt: { gt: new Date() } },
      data: { acceptedAt: new Date(), acceptedByUserId: user.id },
    });
    if (count === 0) {
      // Taken, renewed or withdrawn since it was read: say which.
      assertOpen(await tx.teamInvite.findUnique({ where: { id: invite.id } }));
      throw invalid('used');
    }
  }

  private async joinStudio(user: User, invite: TeamInvite): Promise<AcceptInviteDto> {
    const studioId = invite.studioId!;
    await transact(this.db, async (tx) => {
      await lockStudio(tx, studioId);
      await this.claim(tx, user, invite);
      const existing = await tx.studioMember.count({ where: { studioId, userId: user.id } });
      if (existing > 0) return;
      const plan = await this.plans.forStudio(studioId, tx);
      if (!plan) throw new AppError('read_only');
      const members = await tx.studioMember.count({ where: { studioId } });
      this.plans.assertWithinLimit(plan.limits.teamSize, members, 'team');
      await tx.studioMember.create({ data: { studioId, userId: user.id, role: 'member' } });
      await this.record(tx, user, invite, { studioId });
    });
    return { kind: invite.kind, weddingId: null, studioId };
  }

  private async joinWedding(
    user: User,
    invite: TeamInvite,
    role: 'couple' | 'helper',
  ): Promise<AcceptInviteDto> {
    const weddingId = invite.weddingId!;
    const { limits } = await this.plans.get('couple_free');
    await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      // The lock of wedding creation, so the couple quota holds against it too.
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
      await this.claim(tx, user, invite);
      const member = await tx.weddingMember.findUnique({
        where: { weddingId_userId: { weddingId, userId: user.id } },
      });
      if (member?.role === 'couple') return;
      const sections = role === 'helper' ? invite.sections : [];
      let partners = 0;
      if (role === 'couple') {
        partners = await tx.weddingMember.count({ where: { weddingId, role: 'couple' } });
        // The studio only brings in the first partner; anyone later is the couple's choice.
        if (invite.studioId && partners > 0) throw invalid('revoked');
        await this.assertCoupleRoom(tx, user, weddingId, partners, limits);
      }
      await tx.weddingMember.upsert({
        where: { weddingId_userId: { weddingId, userId: user.id } },
        create: { weddingId, userId: user.id, role, sections },
        update: { role, sections },
      });
      if (role === 'couple' && partners === 0) {
        await tx.teamInvite.updateMany({
          where: { ...OPEN, weddingId, kind: 'couple', studioId: { not: null } },
          data: { revokedAt: new Date() },
        });
      }
      await this.record(tx, user, invite, { weddingId });
    });
    return { kind: invite.kind, weddingId, studioId: null };
  }

  private async assertCoupleRoom(
    tx: Tx,
    user: User,
    weddingId: string,
    partners: number,
    limits: { maxActiveWeddings: number | null },
  ): Promise<void> {
    if (partners >= 2) throw conflict('couple_full', 'Both partners have joined');
    const weddings = await tx.wedding.findMany({
      where: { members: { some: { userId: user.id, role: 'couple' } } },
      select: { date: true, timezone: true },
    });
    const joined = await tx.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    const now = new Date();
    const active = (w: { date: Date; timezone: string }) =>
      isActiveWedding(fromDbDate(w.date), w.timezone, now);
    if (!active(joined)) return;
    this.plans.assertWithinLimit(
      limits.maxActiveWeddings,
      weddings.filter(active).length,
      'weddings',
    );
  }

  private async chooseStudio(userId: string, studioId: string | undefined): Promise<string> {
    const memberships = await this.db.studioMember.findMany({
      where: { userId },
      select: { studioId: true },
    });
    if (studioId) {
      if (!memberships.some((m) => m.studioId === studioId)) throw new AppError('not_found');
      return studioId;
    }
    if (memberships.length === 0) {
      throw conflict('studio_required', 'Create a studio to accept this invitation');
    }
    if (memberships.length > 1) {
      throw new AppError('validation_failed', 'Request validation failed', [
        { path: 'studioId', message: 'required' },
      ]);
    }
    return memberships[0]!.studioId;
  }

  private async linkStudio(
    user: User,
    invite: TeamInvite,
    studioId: string,
  ): Promise<AcceptInviteDto> {
    const weddingId = invite.weddingId!;
    await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      await lockStudio(tx, studioId);
      await this.claim(tx, user, invite);
      if (await this.plans.memberOverLimit(studioId, user.id, tx)) throw new AppError('read_only');
      const linked = await tx.weddingStudioLink.count({ where: { weddingId, unlinkedAt: null } });
      if (linked > 0) throw conflict('already_linked', 'An organiser is already on board');
      const wedding = await tx.wedding.findUniqueOrThrow({ where: { id: weddingId } });
      const now = new Date();
      const date = fromDbDate(wedding.date);
      const plan = await this.plans.forStudio(studioId, tx);
      if (!plan || isArchived(date, wedding.timezone, now)) throw new AppError('read_only');
      // Excluded: this wedding may still be holding the place of an earlier link.
      const { total } = await this.plans.studioUsage(studioId, tx, weddingId);
      this.plans.assertWithinLimit(plan.limits.maxActiveWeddings, total, 'weddings');
      await tx.weddingStudioLink.create({
        data: { weddingId, studioId, linkedByUserId: user.id, fullProvidedAt: now },
      });
      await this.record(tx, user, invite, { weddingId, studioId });
    });
    return { kind: invite.kind, weddingId, studioId };
  }

  private record(
    tx: Tx,
    user: User,
    invite: TeamInvite,
    scope: { weddingId?: string; studioId?: string },
  ) {
    return this.activity.record(
      {
        ...scope,
        actor: { type: 'user', userId: user.id, label: user.name },
        action: 'team.joined',
        entityType: 'team',
        entityId: invite.id,
        meta: { kind: invite.kind },
      },
      tx,
    );
  }
}

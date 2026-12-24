import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type {
  InvitedHelperDto,
  InviteDto,
  RemovedStudioMemberDto,
  StudioTeamDto,
} from '@wp/core/contracts/team';
import { AppError } from '@wp/core/errors';
import type { Db, DbClient, StudioMember, User } from '@wp/db';
import type { StudioContext } from '../../access/types.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { DB } from '../../infra/tokens.js';
import { transact, type Tx } from '../../infra/transaction.js';
import { Mailer } from '../../mail/mailer.js';
import { grantKey, helperGrants } from './grants.js';
import { InviteTokens, type Issued } from './invite-tokens.js';
import { helperSections, OPEN, toInviteDto } from './mapping.js';

const conflict = (reason: string, message: string) => new AppError('conflict', message, { reason });

/** Quota checks and ownership changes of one studio take turns on its row. */
export const lockStudio = async (tx: Tx, studioId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "Studio" WHERE "id" = ${studioId} FOR UPDATE`;
};

@Injectable()
export class StudioTeamService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly plans: Plans,
    private readonly tokens: InviteTokens,
    private readonly mailer: Mailer,
    private readonly activity: ActivityLog,
  ) {}

  async team({ studioId }: StudioContext, user: User): Promise<StudioTeamDto> {
    const [members, invites, plan] = await Promise.all([
      this.db.studioMember.findMany({
        where: { studioId },
        include: { user: { select: { name: true, email: true } } },
        orderBy: [{ role: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.db.teamInvite.findMany({
        where: { ...OPEN, studioId, kind: 'studio_member' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.plans.forStudio(studioId),
    ]);
    const now = new Date();
    return {
      members: await Promise.all(
        members.map(async (member) => ({
          id: member.id,
          name: member.user.name,
          email: member.user.email,
          role: member.role,
          you: member.userId === user.id,
          readOnly: await this.plans.memberOverLimit(studioId, member.userId),
        })),
      ),
      invites: invites.map((invite) => toInviteDto(invite, now)),
      teamSize: plan?.limits.teamSize ?? null,
    };
  }

  async invite({ studioId }: StudioContext, user: User, email: string): Promise<InviteDto> {
    await this.tokens.assertMayInvite(user, email);
    const issued = await transact(this.db, (tx) => this.issue(tx, studioId, user, email));
    await this.send(studioId, user, issued);
    return toInviteDto(issued.invite);
  }

  async resend(studio: StudioContext, user: User, inviteId: string): Promise<InviteDto> {
    const { email } = await this.openInvite(studio.studioId, inviteId);
    return this.invite(studio, user, email);
  }

  private async openInvite(studioId: string, inviteId: string) {
    const invite = await this.db.teamInvite.findFirst({
      where: { ...OPEN, id: inviteId, studioId, kind: 'studio_member' },
    });
    if (!invite) throw new AppError('not_found');
    return invite;
  }

  /** Open invitations count against the team size, so they cannot overbook it. */
  private async issue(tx: Tx, studioId: string, user: User, email: string): Promise<Issued> {
    await lockStudio(tx, studioId);
    const member = await tx.studioMember.count({ where: { studioId, user: { email } } });
    if (member > 0) throw conflict('already_member', 'Already on the team');
    const plan = await this.plans.forStudio(studioId, tx);
    if (!plan) throw new AppError('read_only');
    const open = await tx.teamInvite.findMany({
      where: { ...OPEN, studioId, kind: 'studio_member' },
    });
    const existing = open.find((i) => i.email === email);
    const now = new Date();
    const members = await tx.studioMember.count({ where: { studioId } });
    const others = open.filter((i) => i.email !== email && i.expiresAt > now).length;
    this.plans.assertWithinLimit(plan.limits.teamSize, members + others, 'team');
    const issued = await this.tokens.write(tx, existing, {
      kind: 'studio_member',
      email,
      studioId,
      invitedByUserId: user.id,
    });
    await this.record(tx, studioId, user, 'team.invited', issued.invite.id);
    return issued;
  }

  private async send(studioId: string, user: User, { invite, url }: Issued): Promise<void> {
    const [studio, account] = await Promise.all([
      this.db.studio.findUniqueOrThrow({ where: { id: studioId }, select: { name: true } }),
      this.db.user.findUnique({ where: { email: invite.email }, select: { locale: true } }),
    ]);
    await this.mailer.sendStudioInvite(invite.email, account?.locale ?? user.locale, {
      kind: 'studioMemberInvite',
      inviter: user.name,
      studio: studio.name,
      days: LIMITS.teamInviteDays,
      url,
    });
  }

  async revoke({ studioId }: StudioContext, user: User, inviteId: string): Promise<void> {
    const { count } = await this.db.teamInvite.updateMany({
      where: { ...OPEN, id: inviteId, studioId, kind: 'studio_member' },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new AppError('not_found');
    await this.record(this.db, studioId, user, 'team.invite_revoked', inviteId);
  }

  /** What removing the member would leave behind, to ask about before removing. */
  async invitedHelpers(
    { studioId }: StudioContext,
    memberId: string,
  ): Promise<{ helpers: InvitedHelperDto[] }> {
    const member = await this.db.studioMember.findFirst({ where: { id: memberId, studioId } });
    if (!member) throw new AppError('not_found');
    return { helpers: await this.helpersInvitedBy(this.db, member) };
  }

  /** The helpers the member brought in keep their access unless `revokeHelpers` is set. */
  async remove(
    { studioId }: StudioContext,
    user: User,
    memberId: string,
    revokeHelpers: boolean,
  ): Promise<RemovedStudioMemberDto> {
    return transact(this.db, async (tx) => {
      await lockStudio(tx, studioId);
      const member = await tx.studioMember.findFirst({ where: { id: memberId, studioId } });
      if (!member) throw new AppError('not_found');
      const invitedHelpers = await this.helpersInvitedBy(tx, member);
      await this.drop(tx, user, member, 'team.removed');
      if (revokeHelpers && invitedHelpers.length > 0) {
        await tx.weddingMember.deleteMany({
          where: { id: { in: invitedHelpers.map((h) => h.memberId) } },
        });
        for (const helper of invitedHelpers) {
          await this.activity.record(
            {
              studioId,
              weddingId: helper.weddingId,
              actor: { type: 'user', userId: user.id, label: user.name },
              action: 'team.removed',
              entityType: 'team',
              entityId: helper.memberId,
              meta: { role: 'helper' },
            },
            tx,
          );
        }
      }
      return { invitedHelpers, revoked: revokeHelpers };
    });
  }

  private async helpersInvitedBy(
    client: DbClient,
    { studioId, userId }: StudioMember,
  ): Promise<InvitedHelperDto[]> {
    const helpers = await client.weddingMember.findMany({
      where: {
        role: 'helper',
        userId: { not: userId },
        wedding: { studioLinks: { some: { studioId, unlinkedAt: null } } },
      },
      include: {
        user: { select: { name: true, email: true } },
        wedding: { select: { partner1Name: true, partner2Name: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const grants = await helperGrants(
      client,
      helpers.map((h) => h.weddingId),
    );
    return helpers.flatMap((helper) => {
      const grant = grants.get(grantKey(helper.weddingId, helper.userId));
      if (grant?.studioId !== studioId || grant.invitedByUserId !== userId) return [];
      return {
        weddingId: helper.weddingId,
        couple: `${helper.wedding.partner1Name} & ${helper.wedding.partner2Name}`,
        memberId: helper.id,
        name: helper.user.name,
        email: helper.user.email,
        sections: helperSections(helper.sections),
      };
    });
  }

  async leave({ studioId }: StudioContext, user: User): Promise<void> {
    await transact(this.db, async (tx) => {
      await lockStudio(tx, studioId);
      const member = await tx.studioMember.findFirst({ where: { userId: user.id, studioId } });
      if (!member) throw new AppError('not_found');
      await this.drop(tx, user, member, 'team.left');
    });
  }

  /**
   * Ends everything the membership gave, at once: the studio role itself, the invitations the
   * person sent or got for the studio, and helper access the studio had handed them.
   */
  private async drop(tx: Tx, actor: User, member: StudioMember, action: string): Promise<void> {
    const { studioId, userId } = member;
    if (member.role === 'owner') {
      throw conflict('owner', 'Hand the studio over before leaving it');
    }
    await tx.studioMember.delete({ where: { id: member.id } });
    const { email } = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    await tx.teamInvite.updateMany({
      where: { ...OPEN, studioId, OR: [{ invitedByUserId: userId }, { email }] },
      data: { revokedAt: new Date() },
    });
    await tx.weddingMember.deleteMany({
      where: {
        userId,
        role: 'helper',
        wedding: {
          studioLinks: { some: { studioId, unlinkedAt: null } },
          teamInvites: { some: { studioId, kind: 'helper', acceptedByUserId: userId } },
        },
      },
    });
    await this.record(tx, studioId, actor, action, member.id);
  }

  async transfer({ studioId }: StudioContext, user: User, memberId: string): Promise<void> {
    await transact(this.db, async (tx) => {
      await lockStudio(tx, studioId);
      // Read again under the lock: two transfers at once must leave one owner.
      const own = await tx.studioMember.findFirst({
        where: { studioId, userId: user.id, role: 'owner' },
      });
      if (!own) throw new AppError('forbidden');
      const next = await tx.studioMember.findFirst({ where: { id: memberId, studioId } });
      if (!next || next.id === own.id) throw new AppError('not_found');
      await tx.studioMember.update({ where: { id: next.id }, data: { role: 'owner' } });
      await tx.studioMember.update({ where: { id: own.id }, data: { role: 'member' } });
      await this.record(tx, studioId, user, 'team.ownership_transferred', next.id);
    });
  }

  private record(client: Db | Tx, studioId: string, user: User, action: string, entityId: string) {
    return this.activity.record(
      {
        studioId,
        actor: { type: 'user', userId: user.id, label: user.name },
        action,
        entityType: 'team',
        entityId,
      },
      client,
    );
  }
}

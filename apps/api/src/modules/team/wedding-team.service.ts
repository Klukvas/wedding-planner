import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { createWeddingInviteSchema, InviteDto, WeddingTeamDto } from '@wp/core/contracts/team';
import { AppError } from '@wp/core/errors';
import { can, canRemoveMember, canUnlinkStudio, decide, type HelperSection } from '@wp/core/policy';
import type { Db, Locale, TeamInvite, User, WeddingMember } from '@wp/db';
import type { z } from 'zod';
import type { WeddingContext } from '../../access/types.js';
import { WeddingAccessService } from '../../access/wedding-access.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { Mailer } from '../../mail/mailer.js';
import { requireSales } from '../../providers/payments/payments.js';
import { grantKey, helperGrants } from './grants.js';
import { InviteTokens, type Issued } from './invite-tokens.js';
import { helperSections, OPEN, toInviteDto } from './mapping.js';
import { lockStudio } from './studio-team.service.js';
import { unlinkHeldUntil } from './unlink-hold.js';

const MAX_COUPLE = 2;
const MAX_HELPERS = 20;

type Input = z.output<typeof createWeddingInviteSchema>;

const conflict = (reason: string, message: string) => new AppError('conflict', message, { reason });

const coupleName = (wedding: { partner1Name: string; partner2Name: string }) =>
  `${wedding.partner1Name} & ${wedding.partner2Name}`;

/** Whether the caller acts for the studio; somebody who is also the couple acts as the couple. */
const actsForStudio = ({ facts }: WeddingContext) =>
  facts.membership?.role !== 'couple' && facts.studio !== null;

const sameSections = (a: readonly string[], b: readonly string[]) =>
  helperSections(a).join() === helperSections(b).join();

/** Open invitations a removed person sent or received. */
export const revokeInvitesOf = (tx: Tx, weddingId: string, user: { id: string; email: string }) =>
  tx.teamInvite.updateMany({
    where: {
      ...OPEN,
      weddingId,
      OR: [{ invitedByUserId: user.id }, { email: user.email }],
    },
    data: { revokedAt: new Date() },
  });

@Injectable()
export class WeddingTeamService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tokens: InviteTokens,
    private readonly mailer: Mailer,
    private readonly activity: ActivityLog,
    private readonly access: WeddingAccessService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async team(context: WeddingContext, user: User): Promise<WeddingTeamDto> {
    const weddingId = context.wedding.id;
    const [members, invites, link] = await Promise.all([
      this.db.weddingMember.findMany({
        where: { weddingId },
        include: { user: { select: { name: true, email: true } } },
        orderBy: [{ role: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.db.teamInvite.findMany({
        where: { ...OPEN, weddingId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.db.weddingStudioLink.findFirst({
        where: { weddingId, unlinkedAt: null },
        include: { studio: { select: { id: true, name: true, isVenue: true } } },
      }),
    ]);
    const now = new Date();
    const couples = members.filter((m) => m.role === 'couple').length;
    const own = members.find((m) => m.userId === user.id);
    const write = can(context.facts, 'team', 'write');
    const studio = actsForStudio(context);
    const linkedStudioId = link?.studioId ?? null;
    const grants = await helperGrants(this.db, [weddingId]);
    const held = linkedStudioId
      ? await unlinkHeldUntil(this.db, weddingId, linkedStudioId, now)
      : null;
    // The studio owner is never held: the hold protects them.
    const heldForCaller = held !== null && context.facts.studio?.role !== 'owner';
    const editable = (member: WeddingMember) =>
      member.role === 'helper' &&
      write &&
      (!studio || grants.get(grantKey(weddingId, member.userId))?.studioId === linkedStudioId);
    return {
      members: members.map((member) => ({
        id: member.id,
        name: member.user.name,
        email: member.user.email,
        role: member.role,
        sections: helperSections(member.sections),
        you: member.userId === user.id,
        editable: editable(member),
      })),
      invites: invites.map((invite) => toInviteDto(invite, now)),
      studio: link?.studio ? { ...link.studio, linkedAt: link.linkedAt.toISOString() } : null,
      unlinkHeldUntil: held?.toISOString() ?? null,
      can: {
        inviteCouple: write && couples < MAX_COUPLE && (!studio || couples === 0),
        inviteHelper: write,
        inviteStudio: this.config.payments.driver !== 'off' && write && !studio && !link,
        unlinkStudio: Boolean(link) && canUnlinkStudio(context.facts) && !heldForCaller,
        remove: can(context.facts, 'team', 'delete'),
        leave: own !== undefined && (own.role === 'helper' || couples > 1),
      },
    };
  }

  private assertMayInvite(user: User, { kind, email }: Pick<TeamInvite, 'kind' | 'email'>) {
    if (kind === 'studio_link') requireSales(this.config.payments.driver);
    return this.tokens.assertMayInvite(user, email);
  }

  async invite(context: WeddingContext, user: User, input: Input): Promise<InviteDto> {
    await this.assertMayInvite(user, input);
    const issued = await transact(this.db, (tx) => this.issue(tx, context, user, input));
    await this.send(context, user, issued);
    return toInviteDto(issued.invite);
  }

  async resend(context: WeddingContext, user: User, inviteId: string): Promise<InviteDto> {
    const found = await this.openInvite(this.db, context.wedding.id, inviteId);
    await this.assertMayInvite(user, found);
    const issued = await transact(this.db, async (tx) => {
      await this.lockAndReload(tx, context, user);
      const invite = await this.openInvite(tx, context.wedding.id, inviteId);
      const { kind, email } = invite;
      if (kind === 'studio_member') throw new AppError('not_found');
      const input: Input =
        kind === 'helper'
          ? { kind, email, sections: helperSections(invite.sections) }
          : { kind, email };
      return this.issue(tx, context, user, input);
    });
    await this.send(context, user, issued);
    return toInviteDto(issued.invite);
  }

  private async openInvite(
    client: Db | Tx,
    weddingId: string,
    inviteId: string,
  ): Promise<TeamInvite> {
    const invite = await client.teamInvite.findFirst({
      where: { ...OPEN, id: inviteId, weddingId },
    });
    if (!invite) throw new AppError('not_found');
    return invite;
  }

  /**
   * Takes the wedding lock and decides again who the caller is: they may have been removed, or
   * the studio unlinked, since the guard looked.
   */
  private async lockAndReload(tx: Tx, context: WeddingContext, user: User) {
    await lockWedding(tx, context.wedding.id);
    // Removing a studio member takes the studio's lock, not the wedding's.
    if (context.linkedStudioId) await lockStudio(tx, context.linkedStudioId);
    const current = await this.access.load(context.wedding.id, user.id, tx);
    const decision = current && decide(current.facts, 'team', 'write');
    if (!current || !decision?.allowed) {
      const reason = decision && !decision.allowed ? decision.reason : 'no_access';
      throw new AppError(reason === 'no_access' ? 'not_found' : reason);
    }
    return current;
  }

  /** Every rule of who may be invited, checked under the wedding lock. */
  private async issue(tx: Tx, context: WeddingContext, user: User, input: Input): Promise<Issued> {
    const current = await this.lockAndReload(tx, context, user);
    const weddingId = current.wedding.id;
    const { kind, email } = input;
    const now = new Date();
    const studio = actsForStudio(current);
    const members = await tx.weddingMember.findMany({
      where: { weddingId },
      include: { user: { select: { email: true } } },
    });
    const couples = members.filter((m) => m.role === 'couple').length;
    const member = members.find((m) => m.user.email === email);
    const open = await tx.teamInvite.findMany({ where: { ...OPEN, weddingId } });
    const existing = open.find((i) => i.kind === kind && i.email === email);
    // An open, unexpired invitation already holds its place in the limit.
    const reserved = existing !== undefined && existing.expiresAt > now;
    const pending = (of: TeamInvite['kind']) =>
      open.filter((i) => i.kind === of && i.expiresAt > now && i.email !== email).length;
    const assertRoom = (used: number, limit: number) => {
      if (!reserved && used >= limit) {
        throw new AppError('limit_reached', 'Nobody else can be invited', { limit, name: kind });
      }
    };

    if (kind === 'studio_link') {
      requireSales(this.config.payments.driver);
      if (studio || current.facts.membership?.role !== 'couple') {
        throw new AppError('forbidden', 'Only the couple can invite an organiser');
      }
      const linked = await tx.weddingStudioLink.count({ where: { weddingId, unlinkedAt: null } });
      if (linked > 0) throw conflict('already_linked', 'An organiser is already on board');
    } else if (kind === 'couple') {
      if (member?.role === 'couple') throw conflict('already_member', 'Already on the team');
      if (couples >= MAX_COUPLE) throw conflict('couple_full', 'Both partners have joined');
      if (studio && couples > 0) {
        throw new AppError('forbidden', 'The couple invites the second partner');
      }
      assertRoom(couples + pending('couple'), MAX_COUPLE);
    } else {
      if (member) throw conflict('already_member', 'Already on the team');
      assertRoom(members.length - couples + pending('helper'), MAX_HELPERS);
    }

    // The couple's own invitations are not the studio's to change, only to send again as they
    // are: whatever a studio grants must end with the link.
    const theirs = studio ? open.filter((i) => i.email === email && i.studioId === null) : [];
    const requested = input.kind === 'helper' ? input.sections : [];
    if (theirs.some((i) => i.kind !== kind || !sameSections(i.sections, requested))) {
      throw new AppError('forbidden', 'The couple invited this person');
    }
    const untouched = theirs.length > 0 ? existing : undefined;

    // One open invitation per person, and one organiser asked at a time.
    await tx.teamInvite.updateMany({
      where: {
        ...OPEN,
        weddingId,
        id: existing && { not: existing.id },
        OR: [{ email }, ...(kind === 'studio_link' ? [{ kind }] : [])],
      },
      data: { revokedAt: now },
    });

    // Remembered so that ending the studio's part also ends what it handed out.
    const studioId = studio && !untouched ? current.linkedStudioId : null;
    const issued = await this.tokens.write(tx, existing, {
      kind,
      email,
      weddingId,
      studioId,
      studioRole: studioId ? current.facts.studio!.role : null,
      sections: requested,
      invitedByUserId: untouched ? untouched.invitedByUserId : user.id,
    });
    await this.record(tx, weddingId, user, 'team.invited', issued.invite.id, { kind });
    return issued;
  }

  private async send(context: WeddingContext, user: User, { invite, url }: Issued): Promise<void> {
    const account = await this.db.user.findUnique({
      where: { email: invite.email },
      select: { locale: true },
    });
    const locale: Locale = account?.locale ?? user.locale;
    const couple = coupleName(context.wedding);
    const data = { inviter: user.name, couple, days: LIMITS.teamInviteDays, url };
    if (invite.kind === 'studio_link') {
      await this.mailer.sendStudioInvite(invite.email, locale, {
        ...data,
        kind: 'studioLinkInvite',
      });
    } else if (invite.kind !== 'studio_member') {
      await this.mailer.sendTeamInvite(invite.email, locale, { ...data, role: invite.kind });
    }
    if (invite.kind === 'couple' && invite.studioRole === 'member') {
      await this.tellStudioOwner(invite, user, couple);
    }
  }

  /** A studio member could be inviting a second address of their own, so the owner is told. */
  private async tellStudioOwner(invite: TeamInvite, sender: User, couple: string): Promise<void> {
    const owners = await this.db.studioMember.findMany({
      where: { studioId: invite.studioId!, role: 'owner' },
      select: { user: { select: { email: true, locale: true } } },
    });
    for (const { user: owner } of owners) {
      await this.mailer.sendStudioCoupleNotice(owner.email, owner.locale, {
        inviter: sender.name,
        couple,
        email: invite.email,
        url: `${this.config.webOrigin}/app/w/${invite.weddingId}`,
      });
    }
  }

  async revoke(context: WeddingContext, user: User, inviteId: string): Promise<void> {
    const weddingId = context.wedding.id;
    const { count } = await this.db.teamInvite.updateMany({
      where: { ...OPEN, id: inviteId, weddingId },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new AppError('not_found');
    await this.record(this.db, weddingId, user, 'team.invite_revoked', inviteId);
  }

  async updateHelper(
    context: WeddingContext,
    user: User,
    memberId: string,
    sections: HelperSection[],
  ): Promise<WeddingTeamDto> {
    const weddingId = context.wedding.id;
    await transact(this.db, async (tx) => {
      const current = await this.lockAndReload(tx, context, user);
      const member = await tx.weddingMember.findFirst({
        where: { id: memberId, weddingId, role: 'helper' },
      });
      if (!member) throw new AppError('not_found');
      if (actsForStudio(current)) {
        // Sections a studio adds to the couple's own helper would outlive the unlink.
        const grants = await helperGrants(tx, [weddingId]);
        const grant = grants.get(grantKey(weddingId, member.userId));
        if (grant?.studioId !== current.linkedStudioId) {
          throw new AppError('forbidden', 'Only the couple changes a helper they invited');
        }
      }
      await tx.weddingMember.update({ where: { id: member.id }, data: { sections } });
      await this.record(tx, weddingId, user, 'team.sections_changed', memberId, { sections });
    });
    return this.team(context, user);
  }

  async remove(context: WeddingContext, user: User, memberId: string): Promise<void> {
    await this.drop(context, user, 'team.removed', { id: memberId }, (target, couples) => {
      if (!canRemoveMember(context.facts, target.role, couples)) {
        throw new AppError('forbidden', 'This person cannot be removed');
      }
    });
  }

  /** Anybody may give up their own access, except the only partner of the couple. */
  async leave(context: WeddingContext, user: User): Promise<void> {
    await this.drop(context, user, 'team.left', { userId: user.id }, (target, couples) => {
      if (target.role === 'couple' && couples <= 1) {
        throw conflict('last_couple', 'The only partner cannot leave the wedding');
      }
    });
  }

  private async drop(
    context: WeddingContext,
    user: User,
    action: string,
    where: { id: string } | { userId: string },
    assertAllowed: (target: WeddingMember, couples: number) => void,
  ): Promise<void> {
    const weddingId = context.wedding.id;
    await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      const target = await tx.weddingMember.findFirst({
        where: { ...where, weddingId },
        include: { user: { select: { id: true, email: true } } },
      });
      if (!target) throw new AppError('not_found');
      const couples = await tx.weddingMember.count({ where: { weddingId, role: 'couple' } });
      assertAllowed(target, couples);
      await tx.weddingMember.delete({ where: { id: target.id } });
      await revokeInvitesOf(tx, weddingId, target.user);
      await this.record(tx, weddingId, user, action, target.id, { role: target.role });
    });
  }

  private record(
    client: Db | Tx,
    weddingId: string,
    user: User,
    action: string,
    entityId: string,
    meta?: { kind?: string; role?: string; sections?: string[] },
  ) {
    return this.activity.record(
      {
        weddingId,
        actor: { type: 'user', userId: user.id, label: user.name },
        action,
        entityType: 'team',
        entityId,
        meta,
      },
      client,
    );
  }
}

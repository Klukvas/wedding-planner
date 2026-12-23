/** Ending an organiser's part in a wedding, by either side. */
import { Inject, Injectable } from '@nestjs/common';
import type { UnlinkConsequencesDto } from '@wp/core/contracts/team';
import { unlinkGraceEnd } from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import { canUnlinkStudio } from '@wp/core/policy';
import { fromDbDate, todayIn } from '@wp/core/time';
import type { Db, User, Wedding } from '@wp/db';
import type { WeddingContext } from '../../access/types.js';
import { hasActiveSubscription } from '../../access/wedding-access.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockHouseholds, lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { InvitesService } from '../invites/invites.service.js';
import { studioBrand } from '../studios/brand.js';
import { grantKey, helperGrants } from './grants.js';
import { OPEN } from './mapping.js';
import { unlinkHeldUntil } from './unlink-hold.js';

@Injectable()
export class StudioLinkService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
    private readonly invites: InvitesService,
  ) {}

  /** Without `confirm` nothing changes and the answer says what confirming would do. */
  unlink(
    context: WeddingContext,
    user: User,
    { confirm, reissueLinks }: { confirm: boolean; reissueLinks: boolean },
  ): Promise<UnlinkConsequencesDto> {
    const { facts, wedding } = context;
    const isCouple = facts.membership?.role === 'couple';
    // Helpers learn nothing; the studio is told why a wedding without a couple stays with it.
    if (!canUnlinkStudio(facts)) {
      if (facts.studio?.role === 'owner' && !facts.hasCouple) {
        throw new AppError('conflict', 'A wedding without a couple stays with the studio', {
          reason: 'no_couple',
        });
      }
      throw new AppError('forbidden');
    }
    // New links break the ones guests hold, which is the couple's decision alone.
    if (reissueLinks && !isCouple) throw new AppError('forbidden');
    const work = async (tx: Tx) => {
      await lockWedding(tx, wedding.id);
      const { linkId, studioId, covered, date, helperIds, consequences } = await this.assess(
        tx,
        wedding.id,
        isCouple,
      );
      if (facts.studio?.role !== 'owner') {
        const until = await unlinkHeldUntil(tx, wedding.id, studioId);
        if (until) {
          throw new AppError('unlink_on_hold', 'The organiser cannot be removed yet', {
            until: until.toISOString(),
          });
        }
      }
      if (!confirm) {
        throw new AppError('confirmation_required', 'The organiser will lose access', consequences);
      }
      const now = new Date();
      await this.plans.recordStudioCover(now, studioId, tx);
      await tx.weddingStudioLink.update({
        where: { id: linkId },
        data: {
          unlinkedAt: now,
          unlinkedByUserId: user.id,
          fullAccessAtUnlink: covered,
          dateAtUnlink: date,
        },
      });
      await tx.weddingMember.deleteMany({ where: { id: { in: helperIds } } });
      await tx.teamInvite.updateMany({
        where: { ...OPEN, weddingId: wedding.id, studioId },
        data: { revokedAt: now },
      });
      if (reissueLinks) {
        consequences.guestLinks.reissued = await this.reissueLinks(tx, wedding.id);
      }
      await this.activity.record(
        {
          weddingId: wedding.id,
          studioId,
          actor: { type: 'user', userId: user.id, label: user.name },
          action: 'studio.unlinked',
          entityType: 'wedding',
          entityId: wedding.id,
        },
        tx,
      );
      return consequences;
    };
    // A new link per household takes longer than the default allows for a large wedding.
    return transact(this.db, work, reissueLinks ? { timeout: 60_000 } : undefined);
  }

  /** A fresh link for every household that had a working one; revoked households stay so. */
  private async reissueLinks(tx: Tx, weddingId: string): Promise<number> {
    const where = {
      weddingId,
      deletedAt: null,
      inviteTokens: { some: { revokedAt: null } },
    };
    const candidates = await tx.household.findMany({ where, select: { id: true } });
    await lockHouseholds(
      tx,
      candidates.map((h) => h.id),
    );
    const households = await tx.household.findMany({ where, select: { id: true } });
    await tx.inviteToken.updateMany({
      where: { householdId: { in: households.map((h) => h.id) }, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    for (const { id } of households) await this.invites.createLink(tx, weddingId, id);
    return households.length;
  }

  private async assess(tx: Tx, weddingId: string, isCouple: boolean) {
    const wedding = await tx.wedding.findUniqueOrThrow({
      where: { id: weddingId },
      include: {
        payments: { where: { status: 'paid', planKey: 'couple_full' }, select: { id: true } },
        studioLinks: { include: { studio: { include: { subscriptions: true } } } },
      },
    });
    const link = wedding.studioLinks.find((l) => l.unlinkedAt === null);
    if (!link?.studio) throw new AppError('not_found');
    const { studio } = link;
    const now = new Date();
    const covered = link.fullProvidedAt !== null || hasActiveSubscription(studio.subscriptions);
    const graceUntil = this.graceAfter(wedding, covered, wedding.studioLinks);
    const grace = graceUntil !== null && todayIn(wedding.timezone, now) <= graceUntil;
    const purchased = wedding.payments.length > 0;
    const helpers = await this.studioHelpers(tx, weddingId, studio.id);
    const brand = await studioBrand({ db: tx, plans: this.plans, config: this.config }, studio);
    const consequences: UnlinkConsequencesDto = {
      studio: { id: studio.id, name: studio.name },
      fullAccess: {
        keeps: purchased ? 'purchase' : grace ? 'grace' : 'none',
        until: !purchased && grace ? graceUntil : null,
      },
      brandRemoved: brand.source === 'studio',
      removedHelpers: helpers.map((h) => ({ memberId: h.id, name: h.user.name })),
      revokedInvites: await tx.teamInvite.count({
        where: { ...OPEN, weddingId, studioId: studio.id },
      }),
      guestLinks: {
        active: await tx.household.count({
          where: { weddingId, deletedAt: null, inviteTokens: { some: { revokedAt: null } } },
        }),
        canReissue: isCouple,
        reissued: 0,
      },
    };
    return {
      linkId: link.id,
      studioId: studio.id,
      covered,
      date: wedding.date,
      helperIds: helpers.map((h) => h.id),
      consequences,
    };
  }

  /** The last day of Full once this link ends, counting what earlier links left behind. */
  private graceAfter(
    wedding: Wedding,
    covered: boolean,
    links: { fullAccessAtUnlink: boolean; dateAtUnlink: Date | null }[],
  ): string | null {
    const anchors = links.flatMap((l) =>
      l.fullAccessAtUnlink && l.dateAtUnlink ? [l.dateAtUnlink] : [],
    );
    if (covered) anchors.push(wedding.date);
    const date = fromDbDate(wedding.date);
    const ends = anchors.map((then) => unlinkGraceEnd(date, fromDbDate(then))).sort();
    return ends.at(-1) ?? null;
  }

  /** Helpers whose current access came from the studio: their latest invitation was its. */
  private async studioHelpers(tx: Tx, weddingId: string, studioId: string) {
    const grants = await helperGrants(tx, [weddingId]);
    const helpers = await tx.weddingMember.findMany({
      where: { weddingId, role: 'helper' },
      include: { user: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return helpers.filter((h) => grants.get(grantKey(weddingId, h.userId))?.studioId === studioId);
  }
}

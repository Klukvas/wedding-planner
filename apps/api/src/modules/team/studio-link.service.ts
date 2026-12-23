/** Ending an organiser's part in a wedding, by either side. */
import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type { UnlinkConsequencesDto } from '@wp/core/contracts/team';
import { withinStudioGrace } from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import { canUnlinkStudio } from '@wp/core/policy';
import { addDays, fromDbDate } from '@wp/core/time';
import type { Db, User } from '@wp/db';
import type { WeddingContext } from '../../access/types.js';
import { hasActiveSubscription } from '../../access/wedding-access.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { studioBrand } from '../studios/brand.js';
import { OPEN } from './mapping.js';

@Injectable()
export class StudioLinkService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
  ) {}

  /** Without `confirm` nothing changes and the answer says what confirming would do. */
  unlink(context: WeddingContext, user: User, confirm: boolean): Promise<UnlinkConsequencesDto> {
    const { facts, wedding } = context;
    // Helpers learn nothing; the studio is told why a wedding without a couple stays with it.
    if (!canUnlinkStudio(facts)) {
      if (facts.studio?.role === 'owner' && !facts.hasCouple) {
        throw new AppError('conflict', 'A wedding without a couple stays with the studio', {
          reason: 'no_couple',
        });
      }
      throw new AppError('forbidden');
    }
    return transact(this.db, async (tx) => {
      await lockWedding(tx, wedding.id);
      const { linkId, studioId, covered, helperIds, consequences } = await this.assess(
        tx,
        wedding.id,
      );
      if (!confirm) {
        throw new AppError('confirmation_required', 'The organiser will lose access', consequences);
      }
      const now = new Date();
      await this.plans.recordStudioCover(now, studioId, tx);
      await tx.weddingStudioLink.update({
        where: { id: linkId },
        data: { unlinkedAt: now, unlinkedByUserId: user.id, fullAccessAtUnlink: covered },
      });
      await tx.weddingMember.deleteMany({ where: { id: { in: helperIds } } });
      await tx.teamInvite.updateMany({
        where: { ...OPEN, weddingId: wedding.id, studioId },
        data: { revokedAt: now },
      });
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
    });
  }

  private async assess(tx: Tx, weddingId: string) {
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
    const date = fromDbDate(wedding.date);
    const covered = link.fullProvidedAt !== null || hasActiveSubscription(studio.subscriptions);
    const grace =
      (covered || wedding.studioLinks.some((l) => l.fullAccessAtUnlink)) &&
      withinStudioGrace(date, wedding.timezone, now);
    const purchased = wedding.payments.length > 0;
    const helpers = await this.studioHelpers(tx, weddingId, studio.id);
    const brand = await studioBrand({ db: tx, plans: this.plans, config: this.config }, studio);
    const consequences: UnlinkConsequencesDto = {
      studio: { id: studio.id, name: studio.name },
      fullAccess: {
        keeps: purchased ? 'purchase' : grace ? 'grace' : 'none',
        until: !purchased && grace ? addDays(date, LIMITS.studioGraceDaysAfterWedding) : null,
      },
      brandRemoved: brand.source === 'studio',
      removedHelpers: helpers.map((h) => ({ memberId: h.id, name: h.user.name })),
      revokedInvites: await tx.teamInvite.count({
        where: { ...OPEN, weddingId, studioId: studio.id },
      }),
    };
    return {
      linkId: link.id,
      studioId: studio.id,
      covered,
      helperIds: helpers.map((h) => h.id),
      consequences,
    };
  }

  /** Helpers whose current access came from the studio: their latest invitation was its. */
  private async studioHelpers(tx: Tx, weddingId: string, studioId: string) {
    const accepted = await tx.teamInvite.findMany({
      where: { weddingId, kind: 'helper', acceptedByUserId: { not: null } },
      orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
      select: { acceptedByUserId: true, studioId: true },
    });
    const latest = new Map(accepted.map((i) => [i.acceptedByUserId!, i.studioId]));
    const theirs = [...latest].filter(([, from]) => from === studioId).map(([userId]) => userId);
    return tx.weddingMember.findMany({
      where: { weddingId, role: 'helper', userId: { in: theirs } },
      include: { user: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }
}

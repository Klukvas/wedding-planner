import { Inject, Injectable } from '@nestjs/common';
import { activeSubscription } from '@wp/core/entitlements';
import { HELPER_SECTIONS, type Section, type WeddingFacts } from '@wp/core/policy';
import { fromDbDate, isArchived } from '@wp/core/time';
import type { PlanKey } from '@wp/config/plans';
import type { Db, StudioSubscription } from '@wp/db';
import { DB } from '../infra/tokens.js';
import type { StudioContext, WeddingContext } from './types.js';

export const hasActiveSubscription = (subscriptions: StudioSubscription[], now = new Date()) =>
  activeSubscription(
    subscriptions.map((s) => ({ ...s, planKey: s.planKey as PlanKey })),
    now,
  ) !== null;

/** Gathers the facts that core/policy decides on. */
@Injectable()
export class WeddingAccessService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** null when the wedding does not exist. */
  async load(weddingId: string, userId: string): Promise<WeddingContext | null> {
    const row = await this.db.wedding.findUnique({
      where: { id: weddingId },
      include: {
        members: { where: { OR: [{ userId }, { role: 'couple' }] } },
        studioLinks: {
          where: { unlinkedAt: null },
          include: {
            studio: { include: { members: { where: { userId } }, subscriptions: true } },
          },
        },
      },
    });
    if (!row) return null;
    const { members, studioLinks, ...wedding } = row;
    const own = members.find((m) => m.userId === userId);
    const link = studioLinks[0];
    const studioMember = link?.studio?.members[0];

    const facts: WeddingFacts = {
      archived: isArchived(fromDbDate(wedding.date), wedding.timezone, new Date()),
      hasCouple: members.some((m) => m.role === 'couple'),
      membership: !own
        ? null
        : own.role === 'couple'
          ? { role: 'couple' }
          : {
              role: 'helper',
              sections: own.sections.filter((s): s is Section =>
                (HELPER_SECTIONS as readonly string[]).includes(s),
              ),
            },
      studio: studioMember
        ? {
            role: studioMember.role,
            subscriptionActive: hasActiveSubscription(link!.studio!.subscriptions),
          }
        : null,
    };
    return { wedding, facts, linkedStudioId: link?.studioId ?? null };
  }

  /** null when the caller is not a member, so foreign studios look like missing ones. */
  async loadStudio(studioId: string, userId: string): Promise<StudioContext | null> {
    const member = await this.db.studioMember.findUnique({
      where: { studioId_userId: { studioId, userId } },
      include: { studio: { select: { subscriptions: true } } },
    });
    if (!member) return null;
    return {
      studioId,
      role: member.role,
      subscriptionActive: hasActiveSubscription(member.studio.subscriptions),
    };
  }
}

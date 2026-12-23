import { Inject, Injectable } from '@nestjs/common';
import { activeSubscription } from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import {
  decide,
  HELPER_SECTIONS,
  type Action,
  type Section,
  type WeddingFacts,
} from '@wp/core/policy';
import { fromDbDate, isArchived } from '@wp/core/time';
import type { PlanKey } from '@wp/config/plans';
import type { Db, DbClient, StudioSubscription } from '@wp/db';
import { Plans } from '../infra/plans.js';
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
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly plans: Plans,
  ) {}

  /**
   * null when the wedding does not exist. Pass the open transaction to decide again under its
   * locks: access may have been taken away since the guard looked.
   */
  async load(
    weddingId: string,
    userId: string,
    client: DbClient = this.db,
  ): Promise<WeddingContext | null> {
    const row = await client.wedding.findUnique({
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

    const subscriptionActive =
      studioMember !== undefined && hasActiveSubscription(link!.studio!.subscriptions);
    const overLimit =
      subscriptionActive &&
      ((await this.plans.memberOverLimit(link!.studioId!, userId, client)) ||
        (await this.plans.studioOverLimit(link!.studioId!, client)).has(weddingId));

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
      studio: studioMember ? { role: studioMember.role, subscriptionActive, overLimit } : null,
    };
    return { wedding, facts, linkedStudioId: link?.studioId ?? null };
  }

  /**
   * For studio routes that name a wedding outside the path: it must be linked to that very
   * studio, and the caller needs the section there, archive and lapse included.
   */
  async forStudio(
    studioId: string,
    weddingId: string,
    userId: string,
    section: Section,
    action: Action,
  ): Promise<WeddingContext> {
    const context = await this.load(weddingId, userId);
    if (!context || context.linkedStudioId !== studioId || !context.facts.studio) {
      throw new AppError('not_found');
    }
    const decision = decide(context.facts, section, action);
    if (!decision.allowed) {
      throw new AppError(decision.reason === 'read_only' ? 'read_only' : 'forbidden');
    }
    return context;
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
      overLimit: await this.plans.memberOverLimit(studioId, userId),
    };
  }
}

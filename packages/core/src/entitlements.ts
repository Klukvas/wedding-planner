import type { PlanKey, PlanLimits } from '@wp/config/plans';
import { LIMITS } from '@wp/config/limits';
import { addDays, todayIn, type LocalDate } from './time.js';

export const SUBSCRIPTION_STATUSES = [
  'incomplete',
  'trialing',
  'active',
  'scheduled_cancel',
  'past_due',
  'unpaid',
  'paused',
  'canceled',
  'expired',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface SubscriptionFacts {
  planKey: PlanKey;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
}

const DAY_MS = 86_400_000;

export function isSubscriptionActive(sub: SubscriptionFacts, now: Date): boolean {
  const withinPeriod = (graceDays: number) =>
    !sub.currentPeriodEnd || now.getTime() <= sub.currentPeriodEnd.getTime() + graceDays * DAY_MS;
  switch (sub.status) {
    case 'active':
    case 'trialing':
      return withinPeriod(LIMITS.subscriptionRenewalGraceDays);
    case 'scheduled_cancel':
      return withinPeriod(0);
    case 'past_due':
      return withinPeriod(LIMITS.subscriptionPastDueGraceDays);
    default:
      return false;
  }
}

/** The subscription that currently counts, preferring the largest plan. */
export function activeSubscription<T extends SubscriptionFacts>(
  subscriptions: readonly T[],
  now: Date,
): T | null {
  const rank: Partial<Record<PlanKey, number>> = {
    studio_start: 1,
    studio_pro: 2,
    studio_brand: 3,
  };
  return (
    subscriptions
      .filter((sub) => isSubscriptionActive(sub, now))
      .sort((a, b) => (rank[b.planKey] ?? 0) - (rank[a.planKey] ?? 0))[0] ?? null
  );
}

export type CouplePlanKey = Extract<PlanKey, 'couple_free' | 'couple_full'>;
export type PlanSource = 'purchase' | 'studio' | 'studio_grace' | 'unlink_grace' | 'free';

export interface EntitlementFacts {
  now: Date;
  weddingDate: LocalDate;
  timezone: string;
  /** A paid, not refunded one-time purchase for this wedding. */
  purchased: boolean;
  /** The linked studio, if any. */
  studio: {
    subscriptionActive: boolean;
    /** An active subscription was observed during the link, so the couple had Full through it. */
    coveredDuringLink: boolean;
  } | null;
  /** For each past link that ended while the studio was providing Full: the date back then. */
  unlinkDates: readonly LocalDate[];
}

export interface EffectivePlan {
  key: CouplePlanKey;
  source: PlanSource;
}

export function withinStudioGrace(weddingDate: LocalDate, timezone: string, now: Date): boolean {
  return todayIn(timezone, now) <= addDays(weddingDate, LIMITS.studioGraceDaysAfterWedding);
}

/** How far past the date at unlink a postponed wedding still carries the grace. */
export const UNLINK_POSTPONE_LIMIT_DAYS = 365;

/** Last day of the Full plan an unlinked studio leaves behind. */
export function unlinkGraceEnd(weddingDate: LocalDate, dateAtUnlink: LocalDate): LocalDate {
  const latest = addDays(dateAtUnlink, UNLINK_POSTPONE_LIMIT_DAYS);
  // A real postponement counts, an endless one does not.
  const counted = weddingDate < latest ? weddingDate : latest;
  return addDays(counted, LIMITS.studioGraceDaysAfterWedding);
}

export function withinUnlinkGrace(
  weddingDate: LocalDate,
  dateAtUnlink: LocalDate,
  timezone: string,
  now: Date,
): boolean {
  return todayIn(timezone, now) <= unlinkGraceEnd(weddingDate, dateAtUnlink);
}

export function effectiveWeddingPlan(facts: EntitlementFacts): EffectivePlan {
  const full = (source: PlanSource): EffectivePlan => ({ key: 'couple_full', source });
  if (facts.purchased) return full('purchase');
  if (facts.studio?.subscriptionActive) return full('studio');
  const { weddingDate, timezone, now } = facts;
  if (facts.studio?.coveredDuringLink && withinStudioGrace(weddingDate, timezone, now)) {
    return full('studio_grace');
  }
  if (facts.unlinkDates.some((then) => withinUnlinkGrace(weddingDate, then, timezone, now))) {
    return full('unlink_grace');
  }
  return { key: 'couple_free', source: 'free' };
}

/** Whether `add` more items fit under a plan limit. Existing data over the limit stays readable. */
export function fitsLimit(limit: number | null, used: number, add = 1): boolean {
  return limit === null || used + add <= limit;
}

export function remaining(limits: PlanLimits, key: keyof PlanLimits, used: number): number | null {
  const limit = limits[key];
  return limit === null ? null : Math.max(0, limit - used);
}

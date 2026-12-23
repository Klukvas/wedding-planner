/** What the studio billing page decides from the server's answer, apart from how it looks. */
import type { PlanOfferDto, StudioBillingDto, SubscriptionDto } from '@wp/core/contracts/billing';

/**
 * Charging and not running out, as the API counts it: a second one would be paying twice. An
 * `incomplete` one counts only when money is known to be taken; a failed first charge does not.
 */
export const billed = (sub: SubscriptionDto, moneyHeld: boolean) =>
  sub.status !== 'scheduled_cancel' &&
  ((moneyHeld && sub.status === 'incomplete') ||
    ['past_due', 'unpaid', 'paused'].includes(sub.status) ||
    sub.active);

const RANK = { studio_start: 1, studio_pro: 2, studio_brand: 3 };

/**
 * The subscription that sets the limits: the highest of those active, as the API counts it, and
 * otherwise the latest.
 */
export const inEffect = (data: StudioBillingDto): SubscriptionDto | null =>
  data.subscriptions.filter((s) => s.active).sort((a, b) => RANK[b.planKey] - RANK[a.planKey])[0] ??
  data.subscription;

/** What the provider tells us later, so a change is visible only when this differs. */
export const signature = (data: StudioBillingDto) =>
  data.subscriptions.map((s) => `${s.planKey}/${s.interval}/${s.status}`).join(',');

export type Consequence =
  | { key: 'weddings'; used: number; limit: number; count: number }
  | { key: 'team'; used: number; limit: number; count: number }
  | { key: 'halls' }
  | { key: 'brand' };

/** What a change of plan does to the data already there. Nothing is ever deleted. */
export function consequences(
  current: PlanOfferDto | undefined,
  next: PlanOfferDto,
  usage: StudioBillingDto['usage'],
  brandingOn: boolean,
): Consequence[] {
  const list: Consequence[] = [];
  const over = (key: 'weddings' | 'team', used: number, limit: number | null) => {
    if (limit !== null && used > limit) list.push({ key, used, limit, count: used - limit });
  };
  over('weddings', usage.activeWeddings, next.limits.maxActiveWeddings);
  over('team', usage.members, next.limits.teamSize);
  if (current?.features.hallTemplates && !next.features.hallTemplates) list.push({ key: 'halls' });
  if (brandingOn && current?.features.studioBranding && !next.features.studioBranding) {
    list.push({ key: 'brand' });
  }
  return list;
}

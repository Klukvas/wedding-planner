import { describe, expect, it } from 'vitest';
import {
  activeSubscription,
  effectiveWeddingPlan,
  fitsLimit,
  isSubscriptionActive,
  type EntitlementFacts,
} from '../src/entitlements.js';

const facts: EntitlementFacts = {
  now: new Date('2027-05-01T12:00:00Z'),
  weddingDate: '2027-06-12',
  timezone: 'Europe/Kyiv',
  purchased: false,
  studio: null,
  fullAccessAtUnlink: false,
};
const afterGrace = new Date('2027-07-13T00:00:00Z');
const lastGraceDay = new Date('2027-07-12T12:00:00Z');

describe('effective wedding plan', () => {
  it('is free by default', () => {
    expect(effectiveWeddingPlan(facts)).toEqual({ key: 'couple_free', source: 'free' });
  });

  it('keeps a purchase forever', () => {
    const plan = effectiveWeddingPlan({ ...facts, purchased: true, now: afterGrace });
    expect(plan).toEqual({ key: 'couple_full', source: 'purchase' });
  });

  it('is full while the linked studio subscribes', () => {
    const studio = { subscriptionActive: true, coveredDuringLink: true };
    expect(effectiveWeddingPlan({ ...facts, studio }).source).toBe('studio');
  });

  it('does not make the couple pay for a studio lapse until 30 days after the date', () => {
    const studio = { subscriptionActive: false, coveredDuringLink: true };
    expect(effectiveWeddingPlan({ ...facts, studio, now: lastGraceDay }).source).toBe(
      'studio_grace',
    );
    expect(effectiveWeddingPlan({ ...facts, studio, now: afterGrace }).key).toBe('couple_free');
  });

  it('gives nothing for linking a studio that never subscribed', () => {
    const studio = { subscriptionActive: false, coveredDuringLink: false };
    expect(effectiveWeddingPlan({ ...facts, studio }).key).toBe('couple_free');
  });

  it('keeps full after unlink until 30 days after the date', () => {
    const unlinked = { ...facts, fullAccessAtUnlink: true };
    expect(effectiveWeddingPlan({ ...unlinked, now: lastGraceDay }).source).toBe('unlink_grace');
    expect(effectiveWeddingPlan({ ...unlinked, now: afterGrace }).key).toBe('couple_free');
  });
});

describe('subscriptions and quotas', () => {
  const now = new Date('2027-05-10T00:00:00Z');
  const sub = (status: Parameters<typeof isSubscriptionActive>[0]['status'], end: string) => ({
    planKey: 'studio_pro' as const,
    status,
    currentPeriodEnd: new Date(end),
  });

  it('absorbs a late renewal webhook but not a cancelled period', () => {
    expect(isSubscriptionActive(sub('active', '2027-05-08T00:00:00Z'), now)).toBe(true);
    expect(isSubscriptionActive(sub('active', '2027-05-01T00:00:00Z'), now)).toBe(false);
    expect(isSubscriptionActive(sub('scheduled_cancel', '2027-05-08T00:00:00Z'), now)).toBe(false);
    expect(isSubscriptionActive(sub('past_due', '2027-05-05T00:00:00Z'), now)).toBe(true);
    expect(isSubscriptionActive(sub('canceled', '2027-06-01T00:00:00Z'), now)).toBe(false);
  });

  it('prefers the largest active plan', () => {
    const brand = { ...sub('active', '2027-06-01T00:00:00Z'), planKey: 'studio_brand' as const };
    const picked = activeSubscription([sub('active', '2027-06-01T00:00:00Z'), brand], now);
    expect(picked?.planKey).toBe('studio_brand');
  });

  it('treats null as unlimited', () => {
    expect(fitsLimit(null, 10_000)).toBe(true);
    expect(fitsLimit(5, 4)).toBe(true);
    expect(fitsLimit(5, 5)).toBe(false);
    expect(fitsLimit(5, 3, 3)).toBe(false);
  });
});

import { LIMITS } from '@wp/config/limits';
import { addDays, isLocalDate, resolveLocal } from '../time.js';

export const TIMELINE_SHARE_ROLES = ['host', 'venue', 'photographer', 'other'] as const;
export type TimelineShareRole = (typeof TIMELINE_SHARE_ROLES)[number];
export const TIMELINE_SHARE_BLOCKS = ['timeline', 'addresses', 'contacts'] as const;
export type TimelineShareBlock = (typeof TIMELINE_SHARE_BLOCKS)[number];

export function roleSharePreset(role: TimelineShareRole): TimelineShareBlock[] {
  return role === 'other' ? ['timeline', 'addresses'] : [...TIMELINE_SHARE_BLOCKS];
}

export function validShareSelection(
  blocks: readonly TimelineShareBlock[],
  contactIds: readonly string[],
): boolean {
  const pickedContacts = contactIds.length > 0;
  return (
    blocks.length > 0 &&
    new Set(blocks).size === blocks.length &&
    new Set(contactIds).size === contactIds.length &&
    blocks.includes('contacts') === pickedContacts
  );
}

/** The event day and two whole local days, even across a clock change. */
export function roleShareExpiresAt(eventDates: readonly string[], timezone: string): Date | null {
  if (!eventDates.length) return null;
  const last = eventDates.reduce((a, b) => (a > b ? a : b));
  const end = addDays(last, LIMITS.timelineShareDaysAfter + 1);
  return isLocalDate(end) ? resolveLocal(end, '00:00', timezone) : null;
}

export function roleShareStatus(expiresAt: Date | null, now: Date) {
  if (!expiresAt) return 'unavailable';
  return now >= expiresAt ? 'expired' : 'active';
}

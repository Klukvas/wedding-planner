import { LOCALES, type Locale } from '@wp/config/locales';
import type { GuestDto, HouseholdDto, ImportPreviewDto } from '@wp/core/contracts/guests';
import type { ResponseState } from '@/components/ui/badge';

export type AgeGroup = GuestDto['ageGroup'];
export type Side = NonNullable<GuestDto['side']>;
export type ImportIssueCode = ImportPreviewDto['issues'][number]['code'];

export const AGE_GROUP_ORDER = ['adult', 'teen', 'child', 'infant'] as const;
export const SIDE_ORDER = ['partner1', 'partner2', 'both'] as const;
export const CHANNELS = ['telegram', 'viber', 'whatsapp', 'share', 'copy'] as const;
export type Channel = (typeof CHANNELS)[number];

export const guestName = (guest: { firstName: string; lastName: string }) =>
  `${guest.firstName} ${guest.lastName}`.trim();

export function eventState(
  household: HouseholdDto,
  guest: GuestDto,
  eventId: string,
): ResponseState {
  if (!household.eventIds.includes(eventId)) return 'notInvited';
  const status = guest.responses.find((r) => r.eventId === eventId)?.status ?? 'pending';
  return status === 'attending' ? 'yes' : status === 'declined' ? 'no' : 'waiting';
}

/** One word for all events at once: a phone has room for a single status. */
export function overallState(
  household: HouseholdDto,
  guest: GuestDto,
): ResponseState | { coming: number; of: number } {
  const states = household.eventIds.map((id) => eventState(household, guest, id));
  if (states.length === 0) return 'notInvited';
  if (states.includes('waiting')) return 'waiting';
  const coming = states.filter((s) => s === 'yes').length;
  if (coming === states.length) return 'yes';
  return coming === 0 ? 'no' : { coming, of: states.length };
}

export const isComing = (guest: GuestDto, eventId?: string) =>
  guest.responses.some((r) => r.status === 'attending' && (!eventId || r.eventId === eventId));

/** Events that are seated at tables: banquets and any event with someone already placed. */
export const seatedEventIds = (
  events: readonly { id: string; kind: string; seatedGuests: number }[],
): ReadonlySet<string> =>
  new Set(events.filter((e) => e.kind === 'banquet' || e.seatedGuests > 0).map((e) => e.id));

/** Coming to a seated event without a seat there. */
export const lacksSeat = (
  household: HouseholdDto,
  guest: GuestDto,
  seated: ReadonlySet<string>,
  eventId?: string,
) =>
  guest.responses.some(
    (r) =>
      r.status === 'attending' &&
      seated.has(r.eventId) &&
      household.eventIds.includes(r.eventId) &&
      (!eventId || r.eventId === eventId) &&
      !guest.seats.some((s) => s.eventId === r.eventId),
  );

export type Stage = 'notSent' | 'sent' | 'opened' | 'responded' | 'revoked';

/** How far the invitation of this household has travelled. */
export function stageOf(household: HouseholdDto): Stage {
  if (household.linkStatus === 'revoked') return 'revoked';
  if (household.respondedAt) return 'responded';
  if (household.firstOpenedAt) return 'opened';
  return household.sentAt ? 'sent' : 'notSent';
}

export const STAGE_TONE = {
  notSent: 'warn',
  sent: 'neutral',
  opened: 'neutral',
  responded: 'ok',
  revoked: 'danger',
} as const;

/** The wedding's languages, plus the one a household still has from before it was disabled. */
export const languageChoices = (
  enabled: readonly Locale[],
  current?: Locale | 'auto' | 'same',
): Locale[] => LOCALES.filter((l) => enabled.includes(l) || l === current);

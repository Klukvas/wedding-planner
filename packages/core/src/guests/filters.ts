import type { GuestListQuery, HouseholdDto, GuestDto } from '../contracts/guests.js';
import { foldText } from './names.js';

type Filters = Omit<
  GuestListQuery,
  'transfer' | 'lodging' | 'plusOne' | 'sent' | 'opened' | 'responded' | 'deleted'
> & {
  transfer?: boolean;
  lodging?: boolean;
  plusOne?: boolean;
  sent?: boolean;
  opened?: boolean;
  responded?: boolean;
  deleted?: boolean;
};

const is = (wanted: boolean | undefined, actual: unknown) =>
  wanted === undefined || wanted === Boolean(actual);

function matchesSearch(search: string, household: HouseholdDto, guest: GuestDto): boolean {
  const needle = foldText(search);
  if (!needle) return true;
  const texts = [
    `${guest.firstName} ${guest.lastName}`,
    `${guest.lastName} ${guest.firstName}`,
    household.name,
    household.email ?? '',
  ];
  if (texts.some((text) => foldText(text).includes(needle))) return true;
  const digits = search.replace(/[\s()+-]/g, '');
  return /^\d{4,}$/.test(digits) && Boolean(household.phoneE164?.includes(digits));
}

function matchesStatus(filters: Filters, household: HouseholdDto, guest: GuestDto): boolean {
  const { eventId, status, dish } = filters;
  const events = eventId ? household.eventIds.filter((id) => id === eventId) : household.eventIds;
  const statusOf = (id: string) =>
    guest.responses.find((r) => r.eventId === id)?.status ?? 'pending';

  if (status === 'not_invited') return events.length === 0;
  if ((eventId || status) && events.length === 0) return false;
  if (status === 'answered' && !events.some((id) => statusOf(id) !== 'pending')) return false;
  if (status && status !== 'invited' && status !== 'answered') {
    if (!events.some((id) => statusOf(id) === status)) return false;
  }
  if (!dish) return true;
  return guest.responses.some(
    (r) => events.includes(r.eventId) && r.status === 'attending' && r.menuOptionId === dish,
  );
}

function matchesGuest(filters: Filters, household: HouseholdDto, guest: GuestDto): boolean {
  const { age, side, group, tag } = filters;
  if (age === 'children' ? guest.ageGroup === 'adult' : age && guest.ageGroup !== age) return false;
  if (side && guest.side !== side) return false;
  if (group && guest.groupName !== group) return false;
  if (tag && !guest.tags.includes(tag)) return false;
  return (
    is(filters.transfer, guest.needsTransfer) &&
    is(filters.lodging, guest.needsLodging) &&
    is(filters.plusOne, guest.isPlusOne) &&
    matchesStatus(filters, household, guest) &&
    matchesSearch(filters.search ?? '', household, guest)
  );
}

/** Households that still have a guest after filtering, with those guests only. */
export function filterHouseholds(
  households: readonly HouseholdDto[],
  filters: Filters,
): HouseholdDto[] {
  return households
    .filter(
      (household) =>
        is(filters.sent, household.sentAt) &&
        is(filters.opened, household.firstOpenedAt) &&
        is(filters.responded, household.respondedAt),
    )
    .map((household) => ({
      ...household,
      guests: household.guests.filter((guest) => matchesGuest(filters, household, guest)),
    }))
    .filter((household) => household.guests.length > 0);
}

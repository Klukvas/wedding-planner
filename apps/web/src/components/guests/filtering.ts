import type { HouseholdDto } from '@wp/core/contracts/guests';
import { filterHouseholds } from '@wp/core/guests/filters';
import { lacksSeat } from './model';

export type Quick = 'attending' | 'pending' | 'declined' | 'notSent' | 'noSeat';
export const QUICK: readonly Quick[] = ['attending', 'pending', 'declined', 'notSent', 'noSeat'];

export interface Extra {
  side?: 'partner1' | 'partner2' | 'both';
  group?: string;
  tag?: string;
  age?: 'children' | 'adult' | 'infant' | 'child' | 'teen';
  dish?: string;
  transfer?: boolean;
  lodging?: boolean;
  plusOne?: boolean;
  opened?: boolean;
  responded?: boolean;
  notInvited?: boolean;
}

export interface Filters {
  search: string;
  eventId: string | null;
  quick: Quick | null;
  extra: Extra;
}

export const NO_FILTERS: Filters = { search: '', eventId: null, quick: null, extra: {} };

/** The API's own filter rules, applied in the browser so that typing never waits. */
export function applyFilters(
  households: readonly HouseholdDto[],
  { search, eventId, quick, extra }: Filters,
  seated: ReadonlySet<string>,
): HouseholdDto[] {
  const { notInvited, ...rest } = extra;
  const status = notInvited
    ? 'not_invited'
    : quick === 'attending' || quick === 'pending' || quick === 'declined'
      ? quick
      : undefined;
  const found = filterHouseholds(households, {
    ...rest,
    search,
    eventId: eventId ?? undefined,
    status,
    sent: quick === 'notSent' ? false : undefined,
  });
  if (quick !== 'noSeat') return found;
  return found
    .map((household) => ({
      ...household,
      guests: household.guests.filter((g) => lacksSeat(household, g, seated, eventId ?? undefined)),
    }))
    .filter((household) => household.guests.length > 0);
}

export const guestCount = (households: readonly HouseholdDto[]) =>
  households.reduce((sum, h) => sum + h.guests.length, 0);

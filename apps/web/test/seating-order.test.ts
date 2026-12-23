/** Lists are ordered by the interface language, so the server and the browser agree. */
import type { SeatingGuestDto } from '@wp/core/contracts/floor';
import { describe, expect, it } from 'vitest';
import { groupGuests } from '../src/lib/floor/guest-list.js';

const households = { a: 'Smith', b: 'Яковенки', c: 'Adams', d: 'Бондаренки' };
const guests = Object.fromEntries(
  Object.keys(households).map((id) => [
    id,
    { id, householdId: id, firstName: 'A', lastName: households[id as 'a'] } as SeatingGuestDto,
  ]),
);
const names = (locale: string) =>
  groupGuests(guests, households, () => true, locale).map((group) => group.name);

describe('households with Cyrillic and Latin names', () => {
  it('come in the order of the interface language, whatever the runtime thinks', () => {
    expect(names('uk')).toEqual(['Бондаренки', 'Яковенки', 'Adams', 'Smith']);
    expect(names('en')).toEqual(['Adams', 'Smith', 'Бондаренки', 'Яковенки']);
    expect(names('pl')).toEqual(['Adams', 'Smith', 'Бондаренки', 'Яковенки']);
  });
});

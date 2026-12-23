import type { HouseholdDto } from '@wp/core/contracts/guests';
import { describe, expect, it } from 'vitest';
import {
  changedFields,
  guestBody,
  householdBody,
  householdDraft,
  rebase,
  remoteChanges,
} from '../src/components/guests/draft';
import { newCompanion } from '../src/components/rsvp/form-state';

const person = (id: string, firstName: string, status: 'pending' | 'attending' = 'pending') => ({
  id,
  householdId: 'h',
  firstName,
  lastName: 'Коваль',
  ageGroup: 'adult',
  side: null,
  groupName: null,
  tags: [],
  isPlusOne: false,
  needsTransfer: false,
  needsLodging: false,
  logisticsNote: null,
  responses: [{ eventId: 'e1', status, menuOptionId: null }],
  seats: [],
});

const household = (over: Record<string, unknown> = {}) =>
  ({
    id: 'h',
    version: 1,
    name: 'Ковалі',
    preferredLocale: null,
    phoneE164: null,
    email: null,
    note: null,
    message: null,
    plusOnesAllowed: 1,
    eventIds: ['e1'],
    guests: [person('a', 'Олена'), person('b', 'Ігор')],
    ...over,
  }) as unknown as HouseholdDto;

describe('saving a household that changed while its form was open', () => {
  const opened = household();
  const base = householdDraft(opened, null);
  const mine = {
    ...base,
    phone: '+380671234567',
    guests: base.guests.map((g) => (g.id === 'a' ? { ...g, firstName: 'Оленка' } : g)),
  };

  it('sends only what was changed here', () => {
    expect(changedFields(householdBody(base), householdBody(mine))).toEqual({
      phone: '+380671234567',
    });
    expect(changedFields(guestBody(base.guests[0]!), guestBody(mine.guests[0]!))).toEqual({
      firstName: 'Оленка',
    });
    expect(changedFields(guestBody(base.guests[1]!), guestBody(mine.guests[1]!))).toEqual({});
  });

  it('takes untouched fields from the newer household and keeps what was typed', () => {
    const theirs = household({
      version: 2,
      email: 'family@example.test',
      guests: [
        { ...person('a', 'Олена'), needsTransfer: true },
        person('c', 'Марко'),
        person('p', 'Супутник'),
      ],
    });
    const merged = rebase(base, mine, householdDraft(theirs, null));
    expect(merged.phone).toBe('+380671234567');
    expect(merged.email).toBe('family@example.test');
    expect(merged.guests.map((g) => [g.firstName, g.needsTransfer])).toEqual([
      ['Оленка', true],
      ['Марко', false],
      ['Супутник', false],
    ]);
  });

  it('does not bring back somebody removed in the form, nor lose somebody being added', () => {
    const edited = {
      ...base,
      guests: [base.guests[0]!, { ...base.guests[1]!, id: undefined, key: 'new-1' }],
    };
    const merged = rebase(base, edited, base);
    expect(merged.guests.map((g) => g.key)).toEqual(['a', 'new-1']);
  });

  it('says what the others did', () => {
    const theirs = household({
      plusOnesAllowed: 2,
      guests: [person('a', 'Олена', 'attending'), person('c', 'Марко')],
    });
    expect(remoteChanges(opened, theirs)).toEqual([
      { kind: 'reply', name: 'Олена Коваль', eventId: 'e1', status: 'attending' },
      { kind: 'added', name: 'Марко Коваль' },
      { kind: 'removed', name: 'Ігор Коваль' },
      { kind: 'household', fields: ['plusOnes'] },
    ]);
  });
});

describe('a companion typed in by a guest', () => {
  it('starts without an answer for any event', () => {
    const companion = newCompanion('k', ['e1', 'e2']);
    expect(Object.values(companion.answers).map((a) => a.status)).toEqual([null, null]);
  });
});

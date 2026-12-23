import { describe, expect, it } from 'vitest';
import type { HouseholdDto } from '../src/contracts/guests.js';
import { countByEvent } from '../src/guests/counters.js';
import { filterHouseholds } from '../src/guests/filters.js';
import { answersOpen } from '../src/guests/rsvp-state.js';

const answer = (eventId: string, status: 'attending' | 'declined', dish: string | null = null) => ({
  eventId,
  status,
  menuOptionId: dish,
  source: 'guest' as const,
  respondedAt: null,
});

const guest = (firstName: string, extra: Partial<HouseholdDto['guests'][number]> = {}) => ({
  id: firstName,
  householdId: 'h',
  firstName,
  lastName: 'Коваль',
  ageGroup: 'adult' as const,
  side: null,
  groupName: null,
  tags: [],
  isPlusOne: false,
  needsTransfer: false,
  needsLodging: false,
  logisticsNote: null,
  deletedAt: null,
  responses: [],
  seats: [],
  hasDietary: null,
  ...extra,
});

const household = (extra: Partial<HouseholdDto>): HouseholdDto => ({
  id: 'h',
  name: 'Ковалі',
  preferredLocale: null,
  phoneE164: '+380671234567',
  email: null,
  note: null,
  plusOnesAllowed: 0,
  version: 0,
  eventIds: ['a', 'b'],
  linkStatus: 'none',
  sentAt: null,
  firstOpenedAt: null,
  respondedAt: null,
  deletedAt: null,
  message: null,
  guests: [],
  ...extra,
});

const households = [
  household({
    sentAt: '2030-01-01T00:00:00.000Z',
    firstOpenedAt: '2030-01-02T00:00:00.000Z',
    guests: [
      guest('Анна', { responses: [answer('a', 'attending', 'fish')] }),
      guest('Борис', { ageGroup: 'child', responses: [answer('a', 'attending', 'gone')] }),
      guest('Віра', { responses: [answer('a', 'declined')] }),
    ],
  }),
  household({ id: 'h2', name: 'Інші', eventIds: ['a'], guests: [guest('Гнат')] }),
];

describe('counters', () => {
  it('counts invited guests per event', () => {
    const [a, b] = countByEvent(
      [
        { id: 'a', menuOptionIds: ['fish', 'meat'] },
        { id: 'b', menuOptionIds: [] },
      ],
      households,
    );
    expect(a).toEqual({
      eventId: 'a',
      invited: 4,
      opened: 3,
      answered: 3,
      coming: 2,
      notComing: 1,
      pending: 1,
      children: 1,
      childrenComing: 1,
      notSent: 1,
      byDish: [
        { menuOptionId: 'fish', count: 1 },
        { menuOptionId: 'meat', count: 0 },
        { menuOptionId: null, count: 1 },
      ],
    });
    expect(b).toMatchObject({ invited: 3, answered: 0, pending: 3 });
  });

  it('filters by status, dish, search and household state', () => {
    const match = (filters: Parameters<typeof filterHouseholds>[1]) =>
      filterHouseholds(households, filters).flatMap((h) => h.guests.map((g) => g.firstName));
    expect(match({ eventId: 'a', status: 'attending' })).toEqual(['Анна', 'Борис']);
    expect(match({ eventId: 'a', status: 'pending' })).toEqual(['Гнат']);
    expect(match({ eventId: 'b', status: 'not_invited' })).toEqual(['Гнат']);
    expect(match({ dish: 'fish' })).toEqual(['Анна']);
    expect(match({ age: 'children' })).toEqual(['Борис']);
    expect(match({ sent: false })).toEqual(['Гнат']);
    expect(match({ search: 'коваль анна' })).toEqual(['Анна']);
    expect(match({ search: '067 123' })).toHaveLength(4);
    expect(match({ search: 'інші' })).toEqual(['Гнат']);
  });
});

describe('reply date', () => {
  const window = (now: string, timezone = 'America/New_York') =>
    answersOpen({
      deadline: '2030-05-01',
      weddingDate: '2030-06-15',
      timezone,
      now: new Date(now),
    });

  it('closes at the end of the day in the wedding timezone, not in UTC', () => {
    expect(window('2030-05-02T03:59:59Z')).toBe(true);
    expect(window('2030-05-02T04:00:00Z')).toBe(false);
    expect(window('2030-05-01T20:59:59Z', 'Europe/Kyiv')).toBe(true);
    expect(window('2030-05-01T21:00:00Z', 'Europe/Kyiv')).toBe(false);
  });

  it('closes with the archive when no date is set', () => {
    const open = (now: string) =>
      answersOpen({
        deadline: null,
        weddingDate: '2030-06-15',
        timezone: 'Europe/Kyiv',
        now: new Date(now),
      });
    expect(open('2030-07-01T00:00:00Z')).toBe(true);
    expect(open('2030-07-20T00:00:00Z')).toBe(false);
  });
});

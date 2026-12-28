import { QueryClient } from '@tanstack/react-query';
import type { GuestListDto, HouseholdDto } from '@wp/core/contracts/guests';
import { describe, expect, it } from 'vitest';
import {
  changedFields,
  guestBody,
  householdBody,
  householdDraft,
  rebase,
  saveDraftFields,
  type SavedDraft,
  remoteChanges,
} from '../src/components/guests/draft';
import { ApiError } from '../src/lib/api/error';
import { confirmedSelection, deleteOnce, removedPeople } from '../src/components/guests/removal';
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

  it('rebases a partial bulk removal and asks again for the remaining guest', async () => {
    const kept = person('c', 'Марко');
    const before = householdDraft(household({ guests: [...opened.guests, kept] }), null);
    const draft = { ...before, note: 'Keep this', guests: before.guests.slice(2) };
    const approved = removedPeople(before.guests, draft.guests).map((g) => g.id);
    expect(approved).toEqual(['a', 'b']);
    const current = household({
      version: 3,
      guests: [opened.guests[1], kept, person('d', 'Софія')],
    });
    const read = async () => ({ households: [current] }) as GuestListDto;
    const failure = await deleteOnce(
      { client: new QueryClient(), weddingId: 'w' },
      approved,
      async () => {
        throw new ApiError('not_found', 404);
      },
      read,
      opened.id,
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'stale_version', details: { household: current } });
    const next = householdDraft(current, null);
    const merged = rebase(before, draft, next);
    expect(merged.note).toBe('Keep this');
    expect(merged.guests.map((g) => g.id)).toEqual(['c', 'd']);
    const remaining = removedPeople(next.guests, merged.guests).map((g) => g.id);
    expect(remaining).toEqual(['b']);
    expect(confirmedSelection(remaining, approved)).toBe(false);
    expect(confirmedSelection(remaining, ['b'])).toBe(true);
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

it('restores a partial save before editing or removing the newly saved guest', () => {
  const initial = householdDraft(household(), null);
  const saved = person('c', 'Максим');
  const stored = household({ guests: [...household().guests, saved, person('d', 'Софія')] });
  const submitted = householdDraft(household({ guests: [...household().guests, saved] }), null);
  const guest = submitted.guests[2]!;
  guest.dietary = 'PrivateDiet';
  guest.consent = true;
  const draft = { ...submitted, guests: submitted.guests.slice(1) };
  const encoded = JSON.stringify(saveDraftFields(initial, draft, submitted, stored));
  expect(encoded).not.toContain('PrivateDiet');
  expect(encoded).not.toContain('"consent":true');
  const restored = JSON.parse(encoded) as SavedDraft;
  const before = restored.submitted!.guests;
  const edited = { ...restored.draft.guests[1]!, firstName: 'Макс' };
  expect(
    changedFields(guestBody(before.find((g) => g.id === edited.id)!), guestBody(edited)),
  ).toEqual({ firstName: 'Макс' });
  expect(removedPeople(before, restored.draft.guests.slice(0, 1)).map((g) => g.id)).toEqual([
    'a',
    'c',
  ]);
});

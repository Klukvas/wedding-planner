import { expect, it } from 'vitest';
import { needsRemovalConfirmation } from '../../src/modules/guests/removal.js';

const impact = { seats: 1, dietaryNotes: 0, dayContacts: 1, guestIds: ['a', 'b'] };
const approved = {
  confirm: true,
  confirmedGuestIds: ['b', 'a'],
  confirmedDayContacts: 1,
  confirmedSeats: 1,
  confirmedDietaryNotes: 0,
};

it('accepts reordered ids and smaller losses, but asks again for any larger loss', () => {
  expect(needsRemovalConfirmation(approved, impact)).toBe(false);
  expect(needsRemovalConfirmation(approved, { ...impact, dayContacts: 0 })).toBe(false);
  for (const change of [{ dayContacts: 2 }, { seats: 2 }, { dietaryNotes: 1 }]) {
    expect(needsRemovalConfirmation(approved, { ...impact, ...change })).toBe(true);
  }
});

it('requires the same people when resolving households, even with no remaining copies', () => {
  for (const guestIds of [['a', 'c'], ['a', 'b', 'c'], ['a'], ['a', 'a']]) {
    expect(needsRemovalConfirmation(approved, { ...impact, guestIds, dayContacts: 0 })).toBe(true);
  }
  const countOnly = { confirm: true, confirmedDayContacts: 1 };
  expect(needsRemovalConfirmation(countOnly, impact)).toBe(true);
  expect(needsRemovalConfirmation(countOnly, { ...impact, guestIds: undefined })).toBe(false);
});

it('requires ids on collective confirmations even without contacts', () => {
  const legacy = { confirm: true };
  expect(needsRemovalConfirmation(legacy, { ...impact, dayContacts: 0 })).toBe(true);
  expect(needsRemovalConfirmation(legacy, impact)).toBe(true);
  expect(needsRemovalConfirmation({ ...approved, confirmedDayContacts: 0 }, impact)).toBe(true);
  expect(needsRemovalConfirmation({ ...approved, confirm: false }, impact)).toBe(true);
});

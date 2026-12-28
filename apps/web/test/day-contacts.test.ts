import { describe, expect, it } from 'vitest';
import { deleteDayContactQuerySchema } from '@wp/core/contracts/day-contacts';
import { ApiError } from '../src/lib/api/error.js';
import {
  contactRemoval,
  copiedSource,
  editorEvent,
  erasedOnCreate,
  callHref,
  itemDetails,
  matchesSource,
  missingChoice,
  responsibleCall,
} from '../src/components/timeline/contact-model.js';
import { confirmedSelection, removedPeople } from '../src/components/guests/removal.js';

it('confirms removal only when the dialog warns about a known or newly shared contact', () => {
  const dialog = (shared: boolean, error: unknown = null) => {
    const { description, query } = contactRemoval(3, shared, error, 'Delete?', 'Unrevoked link');
    const params = deleteDayContactQuerySchema.parse(
      Object.fromEntries(new URLSearchParams(query)),
    );
    return { description, params };
  };
  const plain = { description: 'Delete?', params: { version: 3 } };
  const warned = {
    description: 'Delete? Unrevoked link',
    params: { version: 3, confirmActiveShare: true },
  };
  expect(dialog(false)).toEqual(plain);
  expect(dialog(false, new ApiError('stale_version', 409))).toEqual(plain);
  expect(dialog(true)).toEqual(warned);
  expect(dialog(false, new ApiError('active_share_confirmation_required', 409))).toEqual(warned);
});

it('tells an erased contact apart from a changed source when a creation is refused', () => {
  expect(erasedOnCreate(new ApiError('stale_version', 409, { erased: true }))).toBe(true);
  expect(erasedOnCreate(new ApiError('stale_version', 409))).toBe(false);
  expect(erasedOnCreate(new ApiError('not_found', 404, { erased: true }))).toBe(false);
});

describe('calling a day contact', () => {
  it('only links canonical numbers', () => {
    expect(callHref('+380671234567')).toBe('tel:+380671234567');
    for (const phone of [
      null,
      undefined,
      '',
      '+01234567',
      '380671234567',
      '+380 67 123 45 67',
      'tel:+380671234567',
      '+380671234567;ext=42',
      '+380671234567\n',
      '+1234567890123456',
    ]) {
      expect(callHref(phone)).toBeNull();
    }
  });
});

describe('contact picker', () => {
  const guest = { id: 'hidden', name: 'Ірина Коваль', phoneE164: '+380671234567' };
  it('sends the displayed source independently of editable contact fields', () => {
    expect(copiedSource('guest', guest)).toEqual({
      guestId: guest.id,
      name: guest.name,
      phoneE164: guest.phoneE164,
      source: 'guest',
    });
    const vendor = { ...guest, phoneE164: null, valid: false, company: 'Studio' };
    for (const company of ['Studio', null]) {
      expect(copiedSource('vendor', { ...vendor, company })).toEqual({
        source: 'vendor',
        vendorId: guest.id,
        name: guest.name,
        phoneE164: null,
        sourceCompany: company,
      });
    }
  });
  it('searches names and numbers locally, without matching source ids', () => {
    expect(matchesSource(guest, '   КОВАЛЬ  ір ')).toBe(true);
    expect(matchesSource(guest, 'Іра')).toBe(false);
    expect(matchesSource(guest, '067 123')).toBe(true);
    expect(matchesSource(guest, 'hidden')).toBe(false);
  });
  it('finds formatted vendor numbers without matching unrelated names or empty digits', () => {
    const vendor = { ...guest, company: 'Studio', valid: true };
    expect(matchesSource(vendor, '+380 (67) 123-45-67')).toBe(true);
    expect(matchesSource(vendor, '(067) 123.45.67')).toBe(true);
    expect(matchesSource(vendor, '+380 (67) 123-45-68')).toBe(false);
    expect(matchesSource(vendor, 'Wrong 123')).toBe(false);
    expect(matchesSource(vendor, '()')).toBe(false);
  });
  it('finds a vendor by company even when there is no number', () => {
    const vendor = { ...guest, company: 'Biały Dom', valid: false, phoneE164: null };
    expect(matchesSource(vendor, 'biały')).toBe(true);
    expect(matchesSource(vendor, '')).toBe(true);
    expect(matchesSource(vendor, 'null')).toBe(false);
  });
});

it('requires a new choice after removal but preserves the selection during an outage', () => {
  const options = [{ id: 'a' }, { id: 'b' }];
  expect(missingChoice('a', options)).toBe(false);
  expect(missingChoice('a', undefined)).toBe(false);
  expect(missingChoice('a', options.slice(1))).toBe(true);
  expect(missingChoice('a', [])).toBe(true);
  expect(missingChoice(null, [])).toBe(false);
  expect(missingChoice('b', options.slice(1))).toBe(false);
});

describe('schedule editor', () => {
  const events = [
    { id: 'a', startTime: '17:00' },
    { id: 'b', startTime: '10:00' },
  ];
  it('keeps the original event through reorder and never falls back to another one', () => {
    expect(editorEvent('a', [events[1]!, events[0]!], events)).toEqual(events[0]);
    expect(editorEvent('a', [events[1]!], events)).toBeUndefined();
    expect(editorEvent('a', events, [events[1]!])).toBeUndefined();
  });
  it('waits for the start time before an after-midnight entry can be edited', () => {
    expect(editorEvent('a', events, [])).toBeUndefined();
    expect(editorEvent('a', events, [{ id: 'a', startTime: '' }])).toBeUndefined();
    expect(editorEvent('a', events, events)?.startTime).toBe('17:00');
  });
});

describe('schedule responsibility', () => {
  const item = {
    location: 'Hall',
    responsible: ' Iris ',
    responsibleContact: { id: 'c', name: 'Iris' },
  };
  it('shows a matching name once and keeps distinct text', () => {
    expect(itemDetails(item)).toBe('Hall · Iris');
    expect(itemDetails({ ...item, responsible: 'Crew' })).toBe('Hall · Crew · Iris');
    expect(itemDetails({ ...item, responsible: null })).toBe('Hall · Iris');
    expect(itemDetails({ ...item, responsible: 'Crew', responsibleContact: null })).toBe(
      'Hall · Crew',
    );
  });

  it('calls only when the schedule and the contact list name the same person', () => {
    const contacts = new Map([['c', { name: 'Iris', phoneE164: '+380671234567' }]]);
    expect(responsibleCall(item.responsibleContact, contacts)).toEqual({
      name: 'Iris',
      phoneE164: '+380671234567',
    });
    expect(responsibleCall({ id: 'c', name: 'Olena' }, contacts)).toBeNull();
    expect(responsibleCall({ id: 'other', name: 'Iris' }, contacts)).toBeNull();
    expect(responsibleCall(null, contacts)).toBeNull();
  });
});

describe('household changes', () => {
  it('removes all and only previously shown people dropped from the draft', () => {
    const people = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, {}];
    expect(removedPeople(people, [{ id: 'b' }, { id: 'new' }, {}])).toEqual([
      { id: 'a' },
      { id: 'c' },
    ]);
  });
  it('ties consent to exactly the people whose combined losses were shown', () => {
    const ids = ['a', 'b'];
    expect(confirmedSelection(ids, ['b', 'a'])).toBe(true);
    expect(confirmedSelection(ids)).toBe(false);
    expect(confirmedSelection(ids, ['a'])).toBe(false);
    expect(confirmedSelection(ids, ['a', 'b', 'c'])).toBe(false);
    expect(confirmedSelection(ids, ['a', 'c'])).toBe(false);
    expect(confirmedSelection(['a', 'a'], ids)).toBe(false);
  });
});

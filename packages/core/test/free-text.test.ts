import { describe, expect, it } from 'vitest';
import { registerSchema } from '../src/contracts/auth.js';
import { cleanText } from '../src/contracts/common.js';
import { eventInputSchema, menuOptionInputSchema } from '../src/contracts/events.js';
import {
  createHouseholdSchema,
  dietaryTextSchema,
  guestListQuerySchema,
} from '../src/contracts/guests.js';
import { submitRsvpSchema } from '../src/contracts/rsvp.js';
import { createStudioSchema } from '../src/contracts/studio.js';
import { updateWeddingSchema } from '../src/contracts/wedding.js';
import { parseGuestText } from '../src/guests/import-text.js';

const guest = (extra: object) => ({ guests: [{ firstName: 'a', ...extra }] });
const rsvp = (extra: object) => ({
  householdPublicId: 'h',
  householdVersion: 0,
  idempotencyKey: 'key-12345',
  locale: 'uk',
  guests: [],
  ...extra,
});
const event = (extra: object) => ({ kind: 'other', startTime: '10:00', ...extra });

const FIELDS: [string, (text: string) => { success: boolean }][] = [
  ['account name', (v) => registerSchema.shape.name.safeParse(v)],
  ['studio name', (v) => createStudioSchema.safeParse({ name: v })],
  ['city', (v) => updateWeddingSchema.safeParse({ city: v })],
  ['venue', (v) => eventInputSchema.safeParse(event({ venueName: v }))],
  ['map link', (v) => eventInputSchema.safeParse(event({ mapUrl: `https://a.test/${v}` }))],
  ['event title', (v) => eventInputSchema.safeParse(event({ title: { pl: v } }))],
  ['dish', (v) => menuOptionInputSchema.safeParse({ label: { en: v } })],
  ['first name', (v) => createHouseholdSchema.safeParse(guest({ firstName: v }))],
  ['last name', (v) => createHouseholdSchema.safeParse(guest({ lastName: v }))],
  ['group', (v) => createHouseholdSchema.safeParse(guest({ groupName: v }))],
  ['tag', (v) => createHouseholdSchema.safeParse(guest({ tags: [v] }))],
  ['logistics note', (v) => createHouseholdSchema.safeParse(guest({ logisticsNote: v }))],
  ['household name', (v) => createHouseholdSchema.safeParse({ ...guest({}), name: v })],
  ['household note', (v) => createHouseholdSchema.safeParse({ ...guest({}), note: v })],
  ['phone', (v) => createHouseholdSchema.safeParse({ ...guest({}), phone: v })],
  ['search', (v) => guestListQuerySchema.safeParse({ search: v })],
  ['dietary', (v) => dietaryTextSchema.safeParse(v)],
  ['message', (v) => submitRsvpSchema.safeParse(rsvp({ message: v }))],
  ['idempotency key', (v) => submitRsvpSchema.safeParse(rsvp({ idempotencyKey: `key-1234${v}` }))],
  [
    'companion name',
    (v) => submitRsvpSchema.safeParse(rsvp({ plusOnes: [{ firstName: v, responses: [] }] })),
  ],
];

describe('free text', () => {
  it.each(FIELDS)('refuses characters the database cannot keep: %s', (_name, parse) => {
    expect(parse('a\tb').success || parse('ab').success).toBe(true);
    for (const bad of ['a\u0000b', 'a\u001bb', 'a\udc00b']) {
      expect(parse(bad).success).toBe(false);
    }
  });

  it('keeps line breaks, tabs and emoji', () => {
    expect(cleanText('a\r\n\tb 💐')).toBe('a\r\n\tb 💐');
    expect(cleanText('a\u0000b\u000bc')).toBe('a b c');
  });

  it('clips companions of a pasted line with a warning', () => {
    const parsed = parseGuestText('Ян +12', 'UA', { maxHouseholdSize: 30, maxTags: 20 });
    expect(parsed.households[0]!.plusOnes).toBe(10);
    expect(parsed.issues).toEqual([
      { row: 1, code: 'too_many_plus_ones', field: 'plusOne', fatal: false },
    ]);
  });
});

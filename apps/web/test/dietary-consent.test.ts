import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { describe, expect, it } from 'vitest';
import {
  formFromView,
  mergeForms,
  toRequest,
  withoutPrivate,
  type Form,
} from '../src/components/rsvp/form-state';
import { coupleDietaryBody, guestConsent, isAccepted } from '../src/lib/dietary-consent';

const viewWith = (studioConnected: boolean | undefined, hasDietary = false) =>
  ({
    householdPublicId: 'h',
    householdVersion: 1,
    message: null,
    studioConnected,
    events: [{ id: 'e1', menu: [] }],
    guests: [
      {
        id: 'a',
        firstName: 'Олена',
        lastName: '',
        ageGroup: 'adult',
        isPlusOne: false,
        needsTransfer: false,
        needsLodging: false,
        hasDietary,
        responses: [{ eventId: 'e1', status: 'attending', menuOptionId: null }],
      },
    ],
  }) as unknown as GuestViewDto;

const typed = (form: Form, consent: Form['consent']): Form => ({
  ...form,
  consent,
  people: form.people.map((p) => ({ ...p, dietary: 'peanuts' })),
});

const sentNote = (form: Form, view: GuestViewDto, locale: 'uk' | 'pl' | 'en') =>
  toRequest(form, view, locale).guests[0]?.dietary;

describe('guest consent text', () => {
  it('names a studio team unless the page knows that none takes part', () => {
    expect(guestConsent(true, 'uk')).toEqual({
      note: 'noteStudio',
      shown: { version: 'guest-studio-2', locale: 'uk' },
    });
    expect(guestConsent(undefined, 'pl').shown.version).toBe('guest-studio-2');
    expect(guestConsent(false, 'en')).toEqual({
      note: 'noteIndependent',
      shown: { version: 'guest-2', locale: 'en' },
    });
  });

  it('counts a tick only for the same text in the same language', () => {
    const shown = { version: 'guest-2', locale: 'uk' as const };
    expect(isAccepted(shown, { ...shown })).toBe(true);
    expect(isAccepted(shown, { ...shown, version: 'guest-studio-2' })).toBe(false);
    expect(isAccepted(shown, { ...shown, locale: 'pl' })).toBe(false);
    expect(isAccepted(null, shown)).toBe(false);
  });
});

describe('reply request', () => {
  const independent = viewWith(false);
  const accepted = typed(formFromView(independent), { version: 'guest-2', locale: 'uk' });

  it('sends the note with the name of the text it was accepted under', () => {
    expect(sentNote(accepted, independent, 'uk')).toEqual({
      text: 'peanuts',
      consent: true,
      consentVersion: 'guest-2',
    });
  });

  it('keeps the note on the page while another text or language is shown', () => {
    expect(sentNote(accepted, viewWith(true), 'uk')).toBeUndefined();
    expect(sentNote(accepted, independent, 'pl')).toBeUndefined();
    // Back to the text the box was ticked under: nothing was cleared on the way.
    expect(sentNote(accepted, independent, 'uk')?.consentVersion).toBe('guest-2');
  });

  it('forgets the tick once the stored note was withdrawn, and keeps the typed text', () => {
    const before = viewWith(false, true);
    const base = formFromView(before);
    const mine = typed(base, { version: 'guest-2', locale: 'uk' });
    const { form } = mergeForms(base, mine, formFromView(viewWith(false, false)), 0);
    expect(form.consent).toBeNull();
    expect(form.people[0]?.dietary).toBe('peanuts');
    // A newer state with the note still there keeps the tick.
    expect(mergeForms(base, mine, formFromView(before), 0).form.consent).toEqual(mine.consent);
  });

  it('never keeps the tick in the browser copy', () => {
    expect(withoutPrivate(accepted).consent).toBeNull();
  });
});

describe('household form', () => {
  it('sends the couple text in the language of the screen', () => {
    expect(coupleDietaryBody('peanuts', true, 'pl')).toEqual({
      text: 'peanuts',
      consentAttested: true,
      consent: { version: 'couple-2', locale: 'pl' },
    });
  });
});

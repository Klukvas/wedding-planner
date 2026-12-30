import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { describe, expect, it } from 'vitest';
import { describeChanges } from '../src/components/overview/changes';
import { eventInstants, icsFile, utcStamp } from '../src/components/invitation/calendar';
import {
  formFromView,
  mergeForms,
  toRequest,
  withoutPrivate,
} from '../src/components/rsvp/form-state';
import { fitPixels, lineCount, textEm, words } from '../src/lib/fit';
import { contrast, MIN_CONTRAST, resolveTheme } from '../src/templates/theme';

const olive = {
  bg: '#e7e1d2',
  paper: '#faf7ef',
  ink: '#22201c',
  inkMuted: '#46423a',
  accent: '#47573b',
  rule: '#b9b09a',
};

describe('template colours', () => {
  it('darkens a pale override until it is readable on both grounds', () => {
    const { tokens, adjusted, refused } = resolveTheme(olive, { accent: '#d9e4c8' });
    expect(refused).toBe(false);
    expect(adjusted).toEqual(['accent']);
    for (const ground of [tokens.bg, tokens.paper]) {
      expect(contrast(tokens.accent, ground)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
  });

  it('keeps the template colours when nothing could be readable', () => {
    const result = resolveTheme(olive, { bg: '#000000', paper: '#ffffff' });
    expect(result).toEqual({ tokens: olive, adjusted: [], refused: true });
  });
});

describe('long names', () => {
  const face = 'cormorant-garamond';

  it('breaks only at spaces and after hyphens', () => {
    expect(words('Олександра-Вікторія Коваль')).toEqual(['Олександра-', 'Вікторія', 'Коваль']);
  });

  it('shrinks until the longest word fits the room', () => {
    const name = 'Krzysztof Brzęczyszczykiewicz';
    const size = fitPixels([name], face, { ideal: 96, room: 300 });
    expect(size).toBeLessThan(96);
    expect(textEm('Brzęczyszczykiewicz', face) * size).toBeLessThanOrEqual(300);
  });

  it('counts the lines of a wrapped name', () => {
    expect(lineCount('Я', face, 96, 1000)).toBe(1);
    expect(lineCount('Олександра-Вікторія Вишневецька', face, 96, 600)).toBeGreaterThan(1);
  });
});

describe('calendar file', () => {
  const kyiv = (date: string, startTime: string, endTime: string | null) => {
    const { start, end } = eventInstants({ date, startTime, endTime }, 'Europe/Kyiv');
    return [utcStamp(start), utcStamp(end)];
  };

  it('follows daylight saving time and runs past midnight', () => {
    expect(kyiv('2027-06-12', '17:00', '01:00')).toEqual(['20270612T140000Z', '20270612T220000Z']);
    expect(kyiv('2027-12-11', '15:00', null)).toEqual(['20271211T130000Z', '20271211T150000Z']);
  });

  it('escapes text and folds long lines by octets', () => {
    const file = icsFile(
      {
        uid: 'a@b',
        title: 'Церемонія, сад; двір',
        start: new Date('2027-06-12T12:00:00Z'),
        end: new Date('2027-06-12T13:00:00Z'),
        location: 'Садиба «Липовий двір», с. Брюховичі, вулиця Лісова, 4',
        url: 'https://example.test/g/x',
      },
      new Date('2027-01-01T00:00:00Z'),
    );
    expect(file.replace(/\r\n /g, '')).toContain('SUMMARY:Церемонія\\, сад\\; двір');
    for (const line of file.split('\r\n')) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
  });
});

describe('reply form', () => {
  const guest = (id: string, firstName: string) => ({
    id,
    firstName,
    lastName: '',
    ageGroup: 'adult' as const,
    isPlusOne: false,
    needsTransfer: false,
    needsLodging: false,
    hasDietary: false,
    responses: [{ eventId: 'e1', status: 'pending' as const, menuOptionId: null }],
  });
  const view = {
    householdPublicId: 'h',
    householdVersion: 1,
    message: null,
    events: [{ id: 'e1', menu: [] }],
    guests: [guest('a', 'Олена'), guest('b', 'Ігор')],
  } as unknown as GuestViewDto;
  const answered = (form: ReturnType<typeof formFromView>, index: number, dietary = '') => ({
    ...form,
    people: form.people.map((p, i) =>
      i === index
        ? { ...p, dietary, answers: { e1: { status: 'attending' as const, dish: '' } } }
        : p,
    ),
  });

  it('never sends dietary text without the ticked consent', () => {
    const form = answered(formFromView(view), 0, 'peanuts');
    expect(JSON.stringify(toRequest(form, view, 'uk'))).not.toContain('peanuts');
    const shown = { version: 'guest-studio-2', locale: 'uk' as const };
    expect(toRequest({ ...form, consent: shown }, view, 'uk').guests[0]?.dietary).toEqual({
      text: 'peanuts',
      consent: true,
      consentVersion: 'guest-studio-2',
    });
  });

  it('keeps own changes and takes the rest when someone else replied meanwhile', () => {
    const base = formFromView(view);
    const mine = { ...answered(base, 0), message: 'mine' };
    const theirs = answered(base, 1);
    const { form, changedByOthers } = mergeForms(base, mine, theirs, 0);
    expect(form.people.map((p) => p.answers.e1?.status)).toEqual(['attending', 'attending']);
    expect(form.message).toBe('mine');
    expect(changedByOthers).toEqual(['Ігор']);
  });

  it('leaves nothing to send once it took a newer state with nothing typed here', () => {
    const base = formFromView(view);
    const theirs = answered(base, 0);
    const { form } = mergeForms(base, base, theirs, 0);
    // The draft is judged by comparing the two as text, so the order of keys counts too.
    expect(JSON.stringify(withoutPrivate(form))).toBe(JSON.stringify(withoutPrivate(theirs)));
  });
});

describe('change feed', () => {
  const line = (to: string) =>
    describeChanges(
      {
        seq: 1,
        createdAt: '2027-01-01T00:00:00.000Z',
        actorType: 'guest',
        householdId: 'h',
        householdName: 'Мельники',
        changes: [
          { guestId: 'g', guestName: 'Іван', eventId: null, field: 'dietary', from: null, to },
        ],
      },
      (key, values) => `${key} ${values?.name ?? ''}${values?.text ?? ''}`,
      { event: () => undefined, dish: () => undefined },
    );

  it('tells a withdrawn consent apart from updated details', () => {
    expect(line('changed')).toEqual(['by Іванdietary ']);
    expect(line('withdrawn')).toEqual(['by ІванdietaryWithdrawn ']);
  });
});

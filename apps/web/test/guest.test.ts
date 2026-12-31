import { readFileSync } from 'node:fs';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { TEMPLATE_THEMES } from '@wp/core/site/templates';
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
import { sheetStyle } from '../src/templates/scope';
import { contrast, MIN_CONTRAST, resolveTheme, sheetColors } from '../src/templates/theme';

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

describe('answer form in the card colours', () => {
  const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
  const tokens = read('styles/tokens.css');
  const paper = read('components/rsvp/paper.module.css');
  const declarations = (block: string) =>
    Object.fromEntries(
      [...block.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1]!, m[2]!.trim()]),
    ) as Record<string, string>;
  const root = declarations(tokens.match(/@theme static \{([\s\S]*?)\n\}/)?.[1] ?? '');
  const sheetBlock = declarations(paper.match(/\.sheet \{([^}]*)\}/)?.[1] ?? '');
  const ROLES = ['action', 'action-hover', 'action-active', 'link', 'nav', 'focus'];
  const PLATE = ['plate', 'plate-text'];
  /** What a utility such as `bg-action` writes: the role's value, inlined from `@theme inline`. */
  const utility = (role: string) => {
    const value = tokens.match(new RegExp(`^\\s*--color-${role}: (.+);$`, 'm'))?.[1];
    if (!value) throw new Error(`no role --color-${role}`);
    return value;
  };
  const middle = { paper: '#5a6b58', bg: '#5a6b58' };
  const cases = Object.values(TEMPLATE_THEMES).flatMap((template) =>
    template.palettes.flatMap((palette) =>
      [{}, middle].map((override) => ({
        label: `${template.key}/${palette.id} ${JSON.stringify(override)}`,
        card: resolveTheme(palette.tokens, override).tokens,
      })),
    ),
  );

  it('inlines the roles, so a subtree that sets --palette-* reaches every utility', () => {
    // A role defined at :root with var() would be resolved there, and the card could not touch it.
    const inline = [...tokens.matchAll(/@theme inline \{([^}]*)\}/g)].map((m) => m[1]).join('');
    for (const role of [...ROLES, ...PLATE]) {
      expect(inline).toContain(`--color-${role}: var(--palette-${role},`);
    }
  });

  it.each(cases)('draws every role in the card colours: $label', ({ card }) => {
    const inv: Record<string, string> = {
      '--inv-bg': card.bg,
      '--inv-paper': card.paper,
      '--inv-ink': card.ink,
      '--inv-accent': card.accent,
      '--inv-rule': card.rule,
    };
    // The cascade on the sheet: its inline style, then its class, then the ground's --inv-*, then :root.
    const scope = {
      ...root,
      ...inv,
      ...sheetBlock,
      ...(sheetStyle(card) as Record<string, string>),
    };
    const resolve = (value: string): string => {
      let out = value;
      for (let guard = 0; out.includes('var('); guard++) {
        if (guard > 20) throw new Error(`cannot resolve ${value}`);
        out = out.replace(/var\((--[\w-]+)(?:,\s*([^()]*))?\)/, (_, name: string, fallback) => {
          const own = scope[name];
          if (own !== undefined) return own;
          if (fallback === undefined) throw new Error(`${name} is not set`);
          return fallback;
        });
      }
      return out.trim();
    };
    const role = (name: string) => resolve(utility(name));
    const onInk = resolve('var(--color-text-on-ink)');
    expect(onInk).toBe(card.paper);
    // As before the roles: the main action is the ink, links and the focus ring the accent.
    expect(role('action')).toBe(card.ink);
    expect(role('action-active')).toBe(card.ink);
    expect(role('action-hover')).toBe(sheetColors(card).inkHover);
    expect(role('link')).toBe(card.accent);
    expect(role('focus')).toBe(card.accent);
    expect(role('nav')).toBe(card.ink);
    for (const fill of ['action', 'action-hover', 'action-active']) {
      expect(contrast(onInk, role(fill)), fill).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
    expect(contrast(role('link'), card.paper)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(contrast(role('nav'), card.paper)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(contrast(role('focus'), card.paper)).toBeGreaterThanOrEqual(3);
    expect(contrast(role('plate-text'), role('plate'))).toBeGreaterThanOrEqual(MIN_CONTRAST);
    // A ticked box is filled with the accent and ticked in the paper.
    expect(contrast(onInk, resolve('var(--color-accent)'))).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });
});

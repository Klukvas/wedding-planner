import { getFeatures } from '@wp/config/features';
import { describe, expect, it } from 'vitest';
import { longDate } from '../src/lib/format.js';
import {
  splitTabs,
  STUDIO_NAV,
  visibleEntries,
  WEDDING_NAV,
  type NavEntry,
} from '../src/lib/nav.js';
import { safeNext } from '../src/lib/safe-next.js';
import { needsSession } from '../src/lib/security/headers.js';
import { checkEmail, checkNewPassword } from '../src/lib/validation.js';

const features = getFeatures({});
const everything = Object.fromEntries(
  WEDDING_NAV.flatMap((entry) => (entry.section ? [[entry.section, 'write']] : [])),
) as Parameters<typeof visibleEntries>[1]['access'];
const finished = (entries: readonly NavEntry[]) => entries.map((e) => ({ ...e, ready: true }));
const keys = (entries: readonly { key: string }[]) => entries.map((e) => e.key);

describe('cabinet navigation', () => {
  it('never shows an unfinished section', () => {
    const shown = visibleEntries(WEDDING_NAV, { features, access: everything });
    expect(shown.every((entry) => entry.ready)).toBe(true);
  });

  it('hides what the policy or a release switch hides', () => {
    const all = finished(WEDDING_NAV);
    const shown = visibleEntries(all, {
      features: { ...features, budget: false },
      access: { ...everything, guests: undefined },
    });
    expect(keys(shown)).not.toContain('budget');
    expect(keys(shown)).not.toContain('guests');
    expect(keys(shown)).toContain('settings');
  });

  it('gives the phone four sections and a place for the rest', () => {
    const { tabs, more } = splitTabs(finished(WEDDING_NAV) as NavEntry[]);
    expect(keys(tabs)).toEqual(['overview', 'guests', 'invitation', 'seating']);
    expect(tabs.length + more.length).toBe(WEDDING_NAV.length);
  });

  it('needs no overflow for five studio sections', () => {
    expect(splitTabs(STUDIO_NAV).more).toEqual([]);
  });
});

describe('return address', () => {
  it.each(['/app', '/app/w/1/overview?tab=2', '/studio/weddings'])('follows %s', (path) => {
    expect(safeNext(path)).toBe(path);
  });

  it.each(['https://evil.test', '//evil.test', '/\\evil.test', '/apple', '/i/token', ['/app'], ''])(
    'ignores %s',
    (path) => {
      expect(safeNext(path)).toBeNull();
    },
  );

  it('asks for a session exactly on the cabinets', () => {
    expect(['/app', '/studio/weddings'].every(needsSession)).toBe(true);
    expect(['/login', '/apple', '/uk', '/i/token'].some(needsSession)).toBe(false);
  });
});

describe('form checks', () => {
  it('names the problem with an address and a new password', () => {
    expect(checkEmail(' ')).toBe('emailRequired');
    expect(checkEmail('olena@')).toBe('emailInvalid');
    expect(checkEmail(' olena@example.test ')).toBeNull();
    expect(checkNewPassword('short')).toBe('passwordShort');
  });
});

describe('dates', () => {
  it('writes the bare year the way stationery does', () => {
    expect(longDate('2027-06-12', 'uk')).toBe('12 червня 2027');
  });
});

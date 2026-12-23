import { LOCALES } from '@wp/config/locales';
import type { ExportDto } from '@wp/core/contracts/print';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { removalHint, replaced } from '../src/components/print/replaced.js';

const file = (createdAt: string, over: Partial<ExportDto> = {}) =>
  ({
    kind: 'seating_list',
    eventId: 'e',
    locale: 'uk',
    paper: 'a3',
    names: false,
    allergyNames: false,
    containsSensitive: false,
    status: 'done',
    expired: false,
    createdAt,
    ...over,
  }) as ExportDto;

describe('an older file of the list', () => {
  const old = file('2027-01-01T10:00:00.000Z', { outdated: true });
  const later = '2027-01-02T10:00:00.000Z';

  it('offers no new one once its replacement is made or being made', () => {
    expect(replaced(old, [file(later), old])).toBe(true);
    expect(replaced(old, [file(later, { status: 'running' }), old])).toBe(true);
    expect(replaced(file(later), [file(later), old])).toBe(false);
  });

  it('still does when the later one failed, expired or is another file', () => {
    expect(replaced(old, [file(later, { status: 'failed' })])).toBe(false);
    expect(replaced(old, [file(later, { expired: true })])).toBe(false);
    expect(replaced(old, [file(later, { locale: 'pl' })])).toBe(false);
    expect(replaced(old, [file(later, { kind: 'place_cards' })])).toBe(false);
  });
});

describe('a file that went with a diet note', () => {
  const gone = file('2027-01-01T10:00:00.000Z', {
    containsSensitive: true,
    expired: true,
    errorCode: 'data_removed',
  });

  it('says why, and names diet notes only to those who may see them', () => {
    expect(removalHint(gone, true)).toBe('removedHint');
    expect(removalHint(gone, false)).toBe('removedHintPlain');
    // One refused while it was being made says the same.
    expect(removalHint({ ...gone, status: 'failed', expired: false }, true)).toBe('removedHint');
    expect(removalHint({ ...gone, errorCode: null }, true)).toBeNull();
  });

  it.each(LOCALES)('has the words for it in %s', (locale) => {
    const url = new URL(`../../../messages/${locale}/print.json`, import.meta.url);
    const words = JSON.parse(readFileSync(url, 'utf8')) as Record<string, string>;
    expect(words.removedHint).toBeTruthy();
    expect(words.removedHintPlain).toBeTruthy();
    expect(words.removedHintPlain).not.toBe(words.removedHint);
  });
});

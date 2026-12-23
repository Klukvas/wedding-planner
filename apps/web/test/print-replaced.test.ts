import type { ExportDto } from '@wp/core/contracts/print';
import { describe, expect, it } from 'vitest';
import { replaced } from '../src/components/print/replaced.js';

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

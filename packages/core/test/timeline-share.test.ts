import { describe, expect, it } from 'vitest';
import { createShareSchema, previewShareSchema } from '../src/contracts/timeline.js';
import {
  roleShareExpiresAt,
  roleSharePreset,
  roleShareStatus,
  TIMELINE_SHARE_BLOCKS,
} from '../src/timeline/index.js';

describe('role share drafts', () => {
  const proof = { requestId: crypto.randomUUID(), fingerprint: 'a'.repeat(64) };
  const draft = { label: 'Band', role: 'host', blocks: ['contacts'] };
  it('initializes independent role presets without selecting anyone', () => {
    for (const role of ['host', 'venue', 'photographer'] as const) {
      expect(roleSharePreset(role)).toEqual(TIMELINE_SHARE_BLOCKS);
      roleSharePreset(role).pop();
      expect(roleSharePreset(role)).toHaveLength(3);
    }
    expect(roleSharePreset('other')).toEqual(['timeline', 'addresses']);
  });

  it('requires an explicit role, unique blocks and exactly the enabled selection', () => {
    for (const change of [
      { role: undefined },
      { role: null },
      { role: 'guest' },
      { blocks: [] },
      { blocks: ['contacts', 'contacts'] },
      { blocks: ['unknown'] },
      { blocks: ['timeline'] },
    ]) {
      expect(previewShareSchema.safeParse({ ...draft, ...change, contactIds: ['a'] }).success).toBe(
        false,
      );
      expect(
        createShareSchema.safeParse({ ...draft, ...change, ...proof, contactIds: ['a'] }).success,
      ).toBe(false);
    }
    for (const ids of [[], ['a', 'a'], Array.from({ length: 201 }, (_, i) => String(i))]) {
      expect(previewShareSchema.safeParse({ ...draft, contactIds: ids }).success).toBe(false);
      expect(createShareSchema.safeParse({ ...draft, ...proof, contactIds: ids }).success).toBe(
        false,
      );
    }
    expect(previewShareSchema.safeParse({ ...draft, contactIds: ['a'] }).success).toBe(true);
    for (const bad of [
      { requestId: undefined },
      { requestId: 'bad' },
      { fingerprint: undefined },
      { fingerprint: 'bad' },
    ]) {
      expect(
        createShareSchema.safeParse({ ...draft, ...proof, contactIds: ['a'], ...bad }).success,
      ).toBe(false);
    }
    expect(createShareSchema.safeParse({ ...draft, ...proof, contactIds: ['a'] }).success).toBe(
      true,
    );
    expect(
      createShareSchema.safeParse({ ...draft, ...proof, blocks: ['addresses'], contactIds: [] })
        .success,
    ).toBe(true);
  });
});

describe('role share expiry', () => {
  const kyiv = (dates: string[]) => roleShareExpiresAt(dates, 'Europe/Kyiv');
  it('uses the latest event regardless of the display order', () => {
    const dates = ['2030-06-15', '2030-06-18', '2030-06-14'];
    expect(kyiv(dates)?.toISOString()).toBe('2030-06-20T21:00:00.000Z');
    expect(kyiv(dates.reverse())).toEqual(kyiv(['2030-06-18']));
    expect(kyiv(['2030-06-15'])?.toISOString()).toBe('2030-06-17T21:00:00.000Z');
  });
  it('counts calendar days through both DST changes and across zones', () => {
    expect(kyiv(['2030-03-29'])?.toISOString()).toBe('2030-03-31T21:00:00.000Z');
    expect(kyiv(['2030-10-25'])?.toISOString()).toBe('2030-10-27T22:00:00.000Z');
    expect(roleShareExpiresAt(['2030-06-15'], 'America/New_York')?.toISOString()).toBe(
      '2030-06-18T04:00:00.000Z',
    );
  });
  it('closes at midnight, follows postponement and fails closed without events', () => {
    const end = kyiv(['2030-06-15'])!;
    expect(roleShareStatus(end, new Date(end.getTime() - 1))).toBe('active');
    expect(roleShareStatus(end, end)).toBe('expired');
    expect(roleShareStatus(kyiv(['2030-07-15']), end)).toBe('active');
    expect(kyiv(['9999-12-28'])?.toISOString()).toBe('9999-12-30T22:00:00.000Z');
    expect(kyiv(['2030-06-15', '9999-12-31'])).toBeNull();
    expect(kyiv([])).toBeNull();
    expect(roleShareStatus(kyiv([]), end)).toBe('unavailable');
  });
});

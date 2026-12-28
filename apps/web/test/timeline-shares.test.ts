import type { PublicAddressDto, TimelineShareDto } from '@wp/core/contracts/timeline';
import { TIMELINE_SHARE_ROLES, roleSharePreset, validShareSelection } from '@wp/core/timeline';
import { describe, expect, it } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { rememberShare, refreshDayPlan } from '../src/lib/query/day-plan.js';
import {
  closingDate,
  closingTime,
  currentShare,
  forRole,
  recipientMap,
  recoveryCheck,
  reviewedShare,
  toggleBlock,
  vanishedPick,
} from '../src/components/timeline/share-model.js';

describe('recipient selection', () => {
  it.each(TIMELINE_SHARE_ROLES)('starts %s with its preset and no people', (role) => {
    const draft = forRole(role, 'Team', 'dinner');
    expect(draft.blocks).toEqual(roleSharePreset(role));
    expect(draft.contactIds).toEqual([]);
    expect(validShareSelection(draft.blocks, draft.contactIds)).toBe(
      !draft.blocks.includes('contacts'),
    );
  });

  it('forgets consent when contacts are disabled but keeps the selection across other switches', () => {
    const original = { ...forRole('host', 'MC', null), contactIds: ['one'] };
    const withoutMap = toggleBlock(original, 'addresses');
    expect(withoutMap.contactIds).toEqual(['one']);
    const hidden = toggleBlock(withoutMap, 'contacts');
    expect(hidden.contactIds).toEqual([]);
    expect(toggleBlock(hidden, 'contacts').contactIds).toEqual([]);
    expect(original.contactIds).toEqual(['one']);
  });

  it('sends only share fields and the fingerprint from the server preview', () => {
    const draft = { ...forRole('venue', '  Reception  ', 'dinner'), contactIds: ['one', 'two'] };
    const fingerprint = 'a'.repeat(64);
    const requestId = crypto.randomUUID();
    expect(reviewedShare(draft, { fingerprint }, requestId)).toEqual({
      label: 'Reception',
      role: 'venue',
      eventId: 'dinner',
      blocks: draft.blocks,
      contactIds: draft.contactIds,
      fingerprint,
      requestId,
    });
  });

  it('drops a removed person only when the list is known and no creation is out', () => {
    const list = { contacts: [{ id: 'one' }] };
    expect(vanishedPick(['one', 'two'], list, false)).toBe(true);
    expect(vanishedPick(['one', 'two'], list, true)).toBe(false);
    expect(vanishedPick(['one'], list, false)).toBe(false);
    expect(vanishedPick(['two'], undefined, false)).toBe(false);
  });
});

describe('link recovered after an uncertain creation', () => {
  const view = (fingerprint: string) => ({
    view: {} as never,
    timezone: 'Europe/Kyiv',
    expiresAt: '2031-06-18T21:00:00.000Z',
    fingerprint,
  });
  it('shows the current recipient view only when it differs from the reviewed one', async () => {
    expect(await recoveryCheck(view('a'), async () => view('a'))).toBeNull();
    expect(await recoveryCheck(view('a'), async () => view('b'))).toEqual({
      preview: view('b'),
      error: null,
    });
    const failure = new Error('offline');
    expect(await recoveryCheck(view('a'), () => Promise.reject(failure))).toEqual({
      preview: null,
      error: failure,
    });
  });
});

describe('cached link visibility', () => {
  const share: TimelineShareDto = {
    id: 's',
    access: 'write',
    label: 'Plan',
    role: 'host',
    eventId: null,
    blocks: ['timeline'],
    status: 'active',
    url: 'https://example.test/t/sample',
    createdAt: '2030-01-01T00:00:00Z',
    timezone: 'Europe/Kyiv',
    expiresAt: '2030-06-17T21:00:00Z',
    revokedAt: null,
    contactCount: 0,
  };
  const end = Date.parse(share.expiresAt!);
  it('removes the URL exactly at closing time without waiting for a refetch', () => {
    expect(currentShare(share, end - 1)).toEqual(share);
    expect(currentShare(share, end)).toMatchObject({ status: 'expired', url: null });
    expect(currentShare({ ...share, status: 'revoked' }, end)).toMatchObject({
      status: 'revoked',
      url: null,
    });
    expect(currentShare({ ...share, role: null, expiresAt: null }, end).url).toBe(share.url);
  });
  it('uses only share access for role and legacy URLs, preserving revoke-only access', () => {
    for (const access of ['read', 'revoke', 'write'] as const) {
      for (const role of ['host', null] as const) {
        expect(currentShare({ ...share, role, access }, end - 1)).toMatchObject({
          access,
          url: access === 'write' ? share.url : null,
        });
      }
    }
  });
  it('keeps the returned link by id, even with identical labels, retries and a failed refresh', async () => {
    const client = new QueryClient();
    const queryKey = ['timeline-shares', 'w'];
    const older = { ...share, id: 'older', url: 'other' };
    client.setQueryData(queryKey, [older]);
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: async () => {
        throw new Error('offline');
      },
      retry: false,
      staleTime: Infinity,
    });
    const stop = observer.subscribe(() => {});
    try {
      rememberShare(client, 'w', share);
      rememberShare(client, 'w', share);
      await refreshDayPlan(client, 'w');
      expect(observer.getCurrentResult().isError).toBe(true);
      expect(client.getQueryData(queryKey)).toEqual([share, older]);
    } finally {
      stop();
      client.clear();
    }
  });
});

describe('recipient dates and maps', () => {
  const location: PublicAddressDto = {
    date: '2027-05-01',
    title: null,
    kind: 'banquet',
    address: 'Rynek 5 & 6',
    venueName: 'Dom',
    latitude: null,
    longitude: null,
    mapUrl: null,
  };

  it('uses the wedding date at midnight, including after a daylight saving transition', () => {
    const closing = { expiresAt: '2027-03-28T21:00:00Z', timezone: 'Europe/Kyiv' };
    expect(closingDate({ ...closing, timezone: 'Europe/Warsaw' }, 'en')).toBe('28 March 2027');
    expect(closingDate(closing, 'uk')).toBe('29 березня 2027');
    expect(closingDate(closing, 'pl')).toBe('29 marca 2027');
    expect(closingDate(closing, 'en')).toBe('29 March 2027');
  });

  it.each([
    ['America/Santiago', '2027-09-05T04:00:00Z', '5 września 2027'],
    ['Africa/Cairo', '2027-04-29T22:00:00Z', '30 kwietnia 2027'],
  ])('shows the real closing time where midnight is skipped in %s', (timezone, expiresAt, date) => {
    expect(closingDate({ expiresAt, timezone }, 'pl')).toBe(date);
    expect(closingTime({ expiresAt, timezone }, 'pl')).toBe('01:00');
    expect(closingTime({ expiresAt: '2027-03-28T21:00:00Z', timezone: 'Europe/Kyiv' }, 'en')).toBe(
      '00:00',
    );
  });

  it.each(['http://example.test', 'javascript:alert(1)', '//example.test', null])(
    'replaces %s with an encoded address search',
    (mapUrl) => {
      const href = recipientMap({ ...location, mapUrl });
      expect(href).toBe(
        'https://www.google.com/maps/search/?api=1&query=Dom%2C%20Rynek%205%20%26%206',
      );
    },
  );

  it('prefers an HTTPS link, then coordinates, and omits a map without a destination', () => {
    const coords = { ...location, latitude: 0, longitude: 12.5 };
    const mapUrl = 'https://example.test/map';
    expect(recipientMap({ ...coords, mapUrl })).toBe(mapUrl);
    expect(recipientMap(coords)).toContain('query=0%2C12.5');
    expect(recipientMap({ ...location, address: null })).toBeNull();
  });
});

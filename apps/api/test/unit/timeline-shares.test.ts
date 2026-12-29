import { readFileSync } from 'node:fs';
import { getBrand } from '@wp/config/brand';
import { TIMELINE_SHARE_BLOCKS, TIMELINE_SHARE_ROLES } from '@wp/core/timeline';
import { hashToken } from '@wp/core/tokens';
import type { Db } from '@wp/db';
import { expect, it, vi } from 'vitest';
import type { WeddingAccessService } from '../../src/access/wedding-access.js';
import { loadConfig } from '../../src/config/env.js';
import type { ActivityLog } from '../../src/infra/activity-log.js';
import type { Plans } from '../../src/infra/plans.js';
import type { BrandContext } from '../../src/modules/studios/brand.js';
import { buildPublicTimeline } from '../../src/modules/timeline/public-view.js';
import { shareState } from '../../src/modules/timeline/share-state.js';
import { SharesService } from '../../src/modules/timeline/shares.service.js';

const event = {
  id: 'e',
  kind: 'banquet',
  title: null,
  date: new Date('2030-06-15'),
  mapUrl: 'javascript:bad',
  venueName: 'Hall',
  address: null,
  latitude: null,
  longitude: null,
};
const item = {
  id: 'i',
  eventId: 'e',
  startTime: '15:00',
  dayOffset: 0,
  durationMin: null,
  title: 'Welcome',
  description: null,
  responsible: 'Host',
  location: null,
  responsibleContactId: 'hidden',
};
const wedding = {
  id: 'w',
  partner1Name: 'Олена',
  partner2Name: 'Тарас',
  timezone: 'Europe/Kyiv',
  locales: ['uk', 'en'],
  defaultLocale: 'uk',
  events: [event],
};
const contact = {
  id: 'hidden',
  version: 3,
  name: 'Selected',
  role: 'host',
  company: null,
  phoneE164: null,
  callFor: null,
  arrivalTime: '11:00',
  eventId: 'elsewhere',
  privateNote: 'secret',
};
const now = new Date('2030-01-01');

function context(title: Record<string, string> | null = null) {
  const db = {
    wedding: { findUniqueOrThrow: async () => wedding },
    event: { findMany: async () => [{ ...event, title }] },
    timelineItem: { findMany: vi.fn(async () => [item]) },
    dayContact: { findMany: vi.fn(async () => [contact]) },
    weddingStudioLink: { findFirst: async () => null },
  };
  // legacy-timeline.txt was recorded under the old default product name.
  const brand = getBrand({ BRAND_NAME: 'Wedding Planner' });
  return { db, dependencies: { db, config: { brand } } as unknown as BrandContext };
}

it('matches the pre-refactor serialized legacy view byte for byte', async () => {
  const { dependencies, db } = context();
  const result = await buildPublicTimeline(dependencies, 'w', { role: null, eventId: 'e' }, now);
  expect(JSON.stringify(result.view)).toBe(
    readFileSync(new URL('../integration/legacy-timeline.txt', import.meta.url), 'utf8'),
  );
  expect(db.dayContact.findMany).not.toHaveBeenCalled();
});

it('applies each stored block combination without falling back to presets or free text', async () => {
  for (const role of TIMELINE_SHARE_ROLES) {
    for (let mask = 1; mask < 8; mask++) {
      const blocks = TIMELINE_SHARE_BLOCKS.filter((_, i) => mask & (1 << i));
      const { dependencies, db } = context();
      const result = await buildPublicTimeline(
        dependencies,
        'w',
        { role, blocks, shareId: 's' },
        now,
      );
      if (result.expiresAt === null) throw new Error('Expected a role share');
      const { view } = result;
      expect(view.role).toBe(role);
      expect(db.timelineItem.findMany).toHaveBeenCalledTimes(mask & 1 ? 1 : 0);
      expect(db.dayContact.findMany).toHaveBeenCalledTimes(mask & 4 ? 1 : 0);
      expect(view.events?.[0]?.items[0]?.responsible).toBe(
        (mask & 5) === 5 ? 'Selected' : undefined,
      );
      expect(view.events?.[0]?.items[0]?.location).toBe((mask & 3) === 3 ? null : undefined);
      expect(view.addresses?.[0]?.mapUrl).toBe(mask & 2 ? null : undefined);
      expect(view.contacts?.[0]?.event).toBeUndefined();
      expect(view.contacts?.[0]?.arrivalTime).toBeUndefined();
      expect(JSON.stringify(view)).not.toMatch(/hidden|secret|Host|javascript|elsewhere|11:00/);
    }
  }
});

it('rejects expired links before reading recipient details', async () => {
  const { dependencies, db } = context();
  await expect(
    buildPublicTimeline(
      dependencies,
      'w',
      { role: 'other', blocks: ['contacts'], shareId: 's' },
      new Date('2030-06-17T21:00:00Z'),
    ),
  ).rejects.toMatchObject({ code: 'token_invalid' });
  expect(db.dayContact.findMany).not.toHaveBeenCalled();
});

it('separates the preview fingerprint from a matching recipient payload', async () => {
  const { dependencies } = context();
  const draft = { role: 'host' as const, blocks: [...TIMELINE_SHARE_BLOCKS] };
  const preview = await buildPublicTimeline(
    dependencies,
    'w',
    { ...draft, contactIds: ['hidden'] },
    now,
  );
  const opened = await buildPublicTimeline(dependencies, 'w', { ...draft, shareId: 's' }, now);
  expect(preview).toMatchObject({
    fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    expiresAt: '2030-06-17T21:00:00.000Z',
  });
  expect(preview.view).toStrictEqual(opened.view);
  expect(JSON.stringify(preview.view)).not.toMatch(/version|hidden|secret/);
  await expect(
    buildPublicTimeline(dependencies, 'w', { ...draft, contactIds: ['hidden', 'missing'] }, now),
  ).rejects.toMatchObject({ code: 'not_found' });
});

it('drops an emptied contacts block, closing links with nothing left', async () => {
  const { dependencies, db } = context();
  db.dayContact.findMany.mockResolvedValue([]);
  await expect(
    buildPublicTimeline(
      dependencies,
      'w',
      { role: 'other', blocks: ['contacts'], shareId: 's' },
      now,
    ),
  ).rejects.toMatchObject({ code: 'token_invalid' });
  const remaining = await buildPublicTimeline(
    dependencies,
    'w',
    { role: 'other', blocks: ['timeline', 'contacts'], shareId: 's' },
    now,
  );
  expect(remaining.view).not.toHaveProperty('contacts');
  expect(remaining.view).not.toHaveProperty('events.0.items.0.responsible');
  expect(remaining.view).toHaveProperty('events.0.items.0.title', 'Welcome');
});

it('opens an old URL by its hash even when its derivation key is gone', async () => {
  const token = 'x'.repeat(22);
  const legacy = {
    id: 's',
    weddingId: 'w',
    eventId: 'e',
    role: null,
    blocks: [],
    keyVersion: 999,
    revokedAt: null as Date | null,
  };
  const config = loadConfig({ NODE_ENV: 'test' });
  const tx = {
    ...context().db,
    timelineShare: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        where.tokenHash === hashToken(token) ? legacy : null,
    },
  };
  const db = { $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as unknown as Db;
  const shares = new SharesService(
    db,
    config,
    {} as Plans,
    {} as ActivityLog,
    {} as WeddingAccessService,
  );
  expect(config.inviteKeyring.keys.has(legacy.keyVersion)).toBe(false);
  expect(shareState(legacy, wedding, 0, config.inviteKeyring.keys, now)).toEqual({
    status: 'active',
    expiresAt: null,
  });
  expect(await shares.open(token)).toMatchObject({ partner1Name: wedding.partner1Name });
  legacy.revokedAt = now;
  await expect(shares.open(token)).rejects.toMatchObject({ code: 'link_revoked' });
});

it.each([
  [{ uk: 'Вечеря', pl: 'Ukryte' }, { uk: 'Вечеря' }],
  [{ pl: 'Ukryte' }, null],
  [
    { en: 'Dinner', uk: 'Вечеря' },
    { uk: 'Вечеря', en: 'Dinner' },
  ],
] as const)('publishes only supplied enabled translations for %j', async (title, expected) => {
  const { dependencies } = context(title);
  const result = await buildPublicTimeline(
    dependencies,
    'w',
    { role: 'host', blocks: ['addresses', 'timeline'], shareId: 's' },
    now,
  );
  if (result.expiresAt === null) throw new Error('Expected a role share');
  expect(result.view.events?.[0]?.title).toEqual(expected);
  expect(result.view.addresses?.[0]?.title).toEqual(expected);
});

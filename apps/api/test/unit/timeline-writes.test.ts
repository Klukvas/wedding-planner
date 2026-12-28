import type { WeddingFacts } from '@wp/core/policy';
import type { Db } from '@wp/db';
import { expect, it, vi } from 'vitest';
import type { WeddingAccessService } from '../../src/access/wedding-access.js';
import { loadConfig } from '../../src/config/env.js';
import type { ActivityLog } from '../../src/infra/activity-log.js';
import { Plans } from '../../src/infra/plans.js';
import { ContactsService } from '../../src/modules/timeline/contacts.service.js';
import { SharesService } from '../../src/modules/timeline/shares.service.js';
import { TimelineService, type Caller } from '../../src/modules/timeline/timeline.service.js';

const context = {
  wedding: { id: 'w', timezone: 'Europe/Kyiv' },
  linkedStudioId: 'studio',
  facts: { membership: { role: 'couple' }, studio: null, archived: false, hasCouple: true },
} as const;
const caller = { context, session: { user: { id: 'u' } } } as unknown as Caller;

function services(membership: WeddingFacts['membership'], archived = false) {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    deletionRequest: { count: async () => 0 },
    dayContact: {
      findUnique: async () => null,
      aggregate: async () => ({ _count: 0, _max: { sortOrder: null } }),
      createMany: vi.fn(),
    },
    guest: {
      findFirst: async () => ({
        id: 'g',
        householdId: 'h',
        firstName: 'A',
        lastName: 'B',
        household: { phoneE164: '+380670013945' },
      }),
    },
    vendor: { findFirst: async () => ({ id: 'v', name: 'Venue', phone: '+380670013945' }) },
  };
  const db = { $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as unknown as Db;
  const load = vi.fn(async () => ({
    ...context,
    facts: { ...context.facts, membership, archived },
  }));
  const access = { load } as unknown as WeddingAccessService;
  const forWedding = vi.fn(async () => ({ features: { timeline: false } }));
  const plans = { forWedding } as unknown as Plans;
  const config = loadConfig({ NODE_ENV: 'test' });
  const activity = {} as ActivityLog;
  return {
    tx,
    load,
    forWedding,
    timeline: new TimelineService(db, plans, activity, access),
    shares: new SharesService(db, config, plans, activity, access),
    contacts: new ContactsService(db, config, activity, access),
  };
}

const guest = {
  requestId: crypto.randomUUID(),
  source: 'guest',
  guestId: 'g',
  name: 'A B',
  role: 'host',
  phoneE164: null,
} as const;
const vendor = {
  requestId: crypto.randomUUID(),
  source: 'vendor',
  vendorId: 'v',
  name: 'Venue',
  sourceCompany: null,
  role: 'host',
  phoneE164: null,
} as const;

it('rechecks source rights for copies and vendor refresh', async () => {
  const { contacts, tx, load } = services({ role: 'helper', sections: ['timeline'] });
  for (const input of [guest, vendor]) {
    await expect(contacts.create(caller, input)).rejects.toMatchObject({ code: 'forbidden' });
  }
  await expect(
    contacts.refresh(caller, 'c', {
      version: 0,
      phoneE164: null,
      vendorUpdatedAt: new Date().toISOString(),
    }),
  ).rejects.toMatchObject({ code: 'forbidden' });
  expect(load).toHaveBeenCalledTimes(3);
  expect(load).toHaveBeenCalledWith('w', 'u', tx);
});

it.each([guest, vendor])(
  'refuses a changed $source phone without disclosing either value',
  async (input) => {
    const { contacts, tx } = services({ role: 'couple' });
    for (const phoneE164 of [null, '+380670013946']) {
      const result = contacts.create(caller, { ...input, phoneE164 });
      await expect(result).rejects.toMatchObject({ code: 'stale_version' });
      await result.catch((error: { message: string; details?: unknown }) => {
        expect(error.message).not.toContain('38067001394');
        expect(JSON.stringify(error.details ?? null)).not.toContain('38067001394');
      });
    }
    expect(tx.dayContact.createMany).not.toHaveBeenCalled();
  },
);

it('rechecks lost timeline access in each read snapshot and removal transaction', async () => {
  const { contacts, shares, timeline, tx, load } = services({
    role: 'helper',
    sections: ['guests'],
  });
  const operations = [
    () => contacts.list(caller),
    () => contacts.guests(caller),
    () => contacts.vendors(caller),
    () => shares.list(caller),
    () =>
      shares.preview(caller, { role: 'host', blocks: ['timeline'], contactIds: [], label: 'Plan' }),
    () => timeline.get(caller),
    () => shares.revoke(caller, 's'),
    () => contacts.remove(caller, 'c', 0),
    () => timeline.update(caller, 'i', { responsibleContactId: 'c' }),
  ];
  for (const run of operations) {
    load.mockClear();
    await expect(run()).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    expect(load).toHaveBeenCalledWith('w', 'u', tx);
  }
});

it('refuses contact deletion if the wedding was archived after the guard checked ownership', async () => {
  const { contacts, tx, load } = services({ role: 'couple' }, true);
  await expect(contacts.remove(caller, 'c', 0, true)).rejects.toMatchObject({
    code: 'read_only',
    status: 403,
  });
  expect(load).toHaveBeenCalledWith('w', 'u', tx);
});

it('rechecks lost source permissions inside the snapshot', async () => {
  const { contacts, tx, load } = services({ role: 'helper', sections: ['timeline'] });
  await expect(contacts.guests(caller)).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  await expect(contacts.vendors(caller)).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  expect(load).toHaveBeenCalledWith('w', 'u', tx);
});

it('checks the paid plan under lock on both responsible assignment paths', async () => {
  const { timeline, tx, forWedding } = services({ role: 'couple' });
  for (const run of [
    () =>
      timeline.create(caller, {
        eventId: 'e',
        startTime: '10:00',
        dayOffset: 0,
        title: 'Start',
        responsibleContactId: 'c',
      }),
    () => timeline.update(caller, 'i', { responsibleContactId: 'c' }),
  ]) {
    await expect(run()).rejects.toMatchObject({ code: 'feature_unavailable', status: 403 });
    expect(forWedding).toHaveBeenCalledWith('w', tx);
    expect(tx.$queryRaw).toHaveBeenCalledBefore(forWedding);
  }
});

it('reads the plan definition from the transaction even with a warm cache', async () => {
  const cached = { key: 'couple_full', features: { timeline: true }, limits: {} };
  const db = { plan: { findMany: async () => [cached] } } as unknown as Db;
  const plans = new Plans(db, {} as ConstructorParameters<typeof Plans>[1]);
  expect((await plans.get('couple_full')).features.timeline).toBe(true);
  const tx = {
    plan: { findUniqueOrThrow: async () => ({ ...cached, features: { timeline: false } }) },
    wedding: {
      findUniqueOrThrow: async () => ({
        date: new Date('2030-06-15'),
        timezone: 'Europe/Kyiv',
        payments: [{ id: 'p' }],
        studioLinks: [],
      }),
    },
  } as unknown as Db;
  expect((await plans.forWedding('w', tx)).features.timeline).toBe(false);
});

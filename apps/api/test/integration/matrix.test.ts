/** Who reaches what, over real HTTP: one representative route per module. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ok } from './fixtures.js';
import { errorCode, startTestApp, weddingInput, type Client, type TestApp } from './harness.js';
import {
  accept,
  join,
  lapse,
  mailedToken,
  person,
  studio,
  weddingTeam,
  type Person,
  type Studio,
} from './studio-fixtures.js';

type Area = 'overview' | 'settings' | 'guests' | 'dietary' | 'invitation' | 'seating' | 'team';
type Probe = [Area, method: 'GET' | 'POST' | 'PATCH', path: string];
type Outcome = 'ok' | 'forbidden' | 'read_only' | 'not_found' | 'unauthenticated';

let t: TestApp;
let couple: Person;
let partner: Person;
let outsider: Person;
const helpers = {} as Record<'guests' | 'dietary' | 'invitation' | 'seating', Person>;
let agency: Studio;
let member: Person;
let former: Studio;
let weddingId: string;
let eventId: string;

beforeAll(async () => {
  t = await startTestApp();
  couple = await person(t, 'couple');
  const events = [{ kind: 'banquet', startTime: '16:00' }];
  const created = await ok(
    couple.client.post<{ id: string }>('/weddings', { ...weddingInput, events }),
    201,
  );
  weddingId = created.id;
  eventId = (await t.db.event.findFirstOrThrow({ where: { weddingId } })).id;

  // One organiser comes and goes, another one stays.
  former = await studio(t);
  agency = await studio(t);
  for (const organiser of [former, agency]) {
    await ok(
      couple.client.post(weddingTeam(weddingId), { kind: 'studio_link', email: organiser.email }),
      201,
    );
    await ok(accept(organiser, await mailedToken(t, organiser.email)));
    if (organiser === former) {
      await ok(couple.client.request('DELETE', `/weddings/${weddingId}/studio?confirm=true`));
    }
  }

  partner = await person(t, 'partner');
  await join(t, couple, weddingTeam(weddingId), partner, { kind: 'couple' });
  for (const section of ['guests', 'dietary', 'invitation', 'seating'] as const) {
    helpers[section] = await person(t, section);
    await join(t, couple, weddingTeam(weddingId), helpers[section], {
      kind: 'helper',
      sections: [section],
    });
  }
  member = await person(t, 'member');
  await join(t, agency, `${agency.base}/team/invites`, member);
  outsider = await person(t, 'outsider');
  await ok(outsider.client.post('/weddings', weddingInput), 201);
  await ok(couple.client.request('PUT', `/weddings/${weddingId}/events/${eventId}/floor`, {}));
});
afterAll(() => t.close());

const weddingProbes = (): Probe[] => {
  const floor = `/events/${eventId}/floor`;
  return [
    ['overview', 'GET', ''],
    ['overview', 'GET', '/events'],
    ['settings', 'GET', '/settings'],
    ['settings', 'POST', '/events'],
    ['guests', 'GET', '/guests'],
    ['guests', 'GET', '/feed'],
    ['guests', 'POST', '/households'],
    ['dietary', 'GET', '/dietary'],
    ['invitation', 'GET', '/invite-links'],
    ['invitation', 'GET', '/delivery'],
    ['invitation', 'GET', '/reminders'],
    ['seating', 'GET', floor],
    ['seating', 'GET', `${floor}/versions`],
    ['seating', 'GET', `/events/${eventId}/seating/violations`],
    ['seating', 'POST', `/events/${eventId}/seating/batch`],
    ['team', 'GET', '/team'],
    ['team', 'POST', '/team/invites'],
  ];
};

/** A write is probed with an empty body: getting as far as validation means access. */
async function probe(client: Client, method: string, path: string): Promise<Outcome> {
  const reply = await client.request(method, path, method === 'GET' ? undefined : {});
  if ([401, 403, 404].includes(reply.status)) return errorCode(reply) as Outcome;
  expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(500);
  return 'ok';
}

async function expectWedding(
  client: Client,
  expected: (area: Area, method: string, path: string) => Outcome,
): Promise<void> {
  for (const [area, method, path] of weddingProbes()) {
    const got = await probe(client, method, `/weddings/${weddingId}${path}`);
    expect([method, path, got]).toEqual([method, path, expected(area, method, path)]);
  }
}

describe('a wedding', () => {
  it('is wholly open to both partners and to the linked studio', async () => {
    for (const who of [couple, partner, agency, member]) {
      await expectWedding(who.client, () => 'ok');
    }
  });

  it('opens to a helper only the granted section', async () => {
    for (const [section, who] of Object.entries(helpers)) {
      await expectWedding(who.client, (area) =>
        area === 'overview' || area === section ? 'ok' : 'forbidden',
      );
    }
  });

  it('does not exist for a stranger or for the studio that was unlinked', async () => {
    await expectWedding(outsider.client, () => 'not_found');
    await expectWedding(former.client, () => 'not_found');
  });

  it('is closed without a session', async () => {
    await expectWedding(t.client(), () => 'unauthenticated');
  });
});

const studioProbes = (): [kind: 'read' | 'work' | 'own', method: string, path: string][] => [
  ['read', 'GET', ''],
  ['read', 'GET', '/weddings'],
  ['read', 'GET', '/team'],
  ['read', 'GET', '/brand'],
  ['read', 'GET', '/halls'],
  ['work', 'POST', '/weddings'],
  ['work', 'POST', '/halls'],
  ['own', 'PATCH', '/brand'],
  ['own', 'POST', '/team/invites'],
  ['own', 'POST', '/team/transfer'],
];

async function expectStudio(
  client: Client,
  expected: (kind: 'read' | 'work' | 'own') => Outcome,
): Promise<void> {
  for (const [kind, method, path] of studioProbes()) {
    const got = await probe(client, method, `${agency.base}${path}`);
    expect([method, path, got]).toEqual([method, path, expected(kind)]);
  }
}

describe('a studio', () => {
  it('lets the owner do everything and a member everything but manage', async () => {
    await expectStudio(agency.client, () => 'ok');
    await expectStudio(member.client, (kind) => (kind === 'own' ? 'forbidden' : 'ok'));
  });

  it('does not exist for anybody else', async () => {
    for (const who of [couple, helpers.seating, outsider, former]) {
      await expectStudio(who.client, () => 'not_found');
    }
    await expectStudio(t.client(), () => 'unauthenticated');
  });

  it('becomes read-only when the subscription ends, while the couple keeps working', async () => {
    await lapse(t, agency.studioId);
    await expectStudio(agency.client, (kind) => (kind === 'read' ? 'ok' : 'read_only'));
    for (const who of [agency, member]) {
      await expectWedding(who.client, (_area, method) => (method === 'GET' ? 'ok' : 'read_only'));
    }
    await expectWedding(couple.client, () => 'ok');
  });
});

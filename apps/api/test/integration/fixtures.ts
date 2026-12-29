import { guestSchema, householdSchema, type HouseholdDto } from '@wp/core/contracts/guests';
import { guestViewSchema, type GuestViewDto } from '@wp/core/contracts/rsvp';
import { guestCsrfCookie } from '@wp/core/http';
import { expect } from 'vitest';
import { weddingInput, type Client, type Reply, type TestApp } from './harness.js';

export { guestSchema, householdSchema };

export const DATE = weddingInput.date;

export const wizardInput = {
  ...weddingInput,
  events: [
    { kind: 'ceremony', startTime: '14:00', venueName: 'Ратуша' },
    { kind: 'banquet', startTime: '16:00' },
    { kind: 'afterparty', startTime: '23:00' },
  ],
};

export async function ok<T>(reply: Promise<Reply<T>>, status = 200): Promise<T> {
  const got = await reply;
  expect([got.status, got.status === status ? null : got.body]).toEqual([status, null]);
  return got.body;
}

export interface Fixture {
  client: Client;
  userId: string;
  weddingId: string;
  publicId: string;
  events: { ceremony: string; banquet: string; afterparty: string };
  base: string;
}

let visitor = 0;
/** Each caller gets its own address, so per-address limits do not add up across tests. */
export const nextIp = () => `198.18.${Math.floor(visitor / 250)}.${(visitor++ % 250) + 1}`;

/** Sending mail needs a confirmed address; this stands in for the link in the mailbox. */
export const verifyEmail = (t: TestApp, userId: string) =>
  t.db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });

export async function couple(t: TestApp, email: string, input: object = wizardInput) {
  const client = t.client({ ip: nextIp() });
  const userId = await client.register(email);
  await verifyEmail(t, userId);
  const wedding = await ok(client.post<{ id: string; publicId: string }>('/weddings', input), 201);
  const base = `/weddings/${wedding.id}`;
  const { events } = await ok(
    client.get<{ events: { id: string; kind: string }[] }>(`${base}/events`),
  );
  return {
    client,
    userId,
    weddingId: wedding.id,
    publicId: wedding.publicId,
    events: Object.fromEntries(events.map((e) => [e.kind, e.id])) as Fixture['events'],
    base,
  } satisfies Fixture;
}

let teammates = 0;
/**
 * The other partner, or a helper with the given sections. One person runs at most three writes
 * at once (common/write-admission), so a race of more parallel writes needs several people.
 */
export async function teammate(
  t: TestApp,
  f: Fixture,
  role: 'couple' | 'helper',
  sections: string[] = [],
): Promise<Client> {
  teammates += 1;
  const client = t.client({ ip: nextIp() });
  const userId = await client.register(`teammate${teammates}@example.test`);
  await verifyEmail(t, userId);
  await t.db.weddingMember.create({ data: { weddingId: f.weddingId, userId, role, sections } });
  return client;
}

export async function addHousehold(f: Fixture, input: object): Promise<HouseholdDto> {
  const household = await ok(f.client.post<HouseholdDto>(`${f.base}/households`, input), 201);
  return householdSchema.parse(household);
}

export async function linkOf(f: Fixture, householdId: string): Promise<string> {
  const link = await ok(
    f.client.post<{ url: string }>(`${f.base}/households/${householdId}/invite-link`),
  );
  return link.url;
}

export const tokenOf = (url: string) => url.slice(url.lastIndexOf('/') + 1);

export interface Guest {
  client: Client;
  publicId: string;
  view(): Promise<GuestViewDto>;
}

/** What the web route handler of /i/{token} does, followed by the page's own requests. */
export async function openLink(t: TestApp, url: string, ip = nextIp()): Promise<Guest> {
  const client = t.client({ ip });
  const session = await ok(
    client.post<{ publicId: string }>('/public/guest-sessions', { token: tokenOf(url) }),
  );
  client.csrf = client.cookies.get(guestCsrfCookie(session.publicId));
  return {
    client,
    publicId: session.publicId,
    view: async () => guestViewSchema.parse(await ok(client.get(`/guest/${session.publicId}`))),
  };
}

export async function upload<T>(
  t: TestApp,
  client: Client,
  path: string,
  bytes: Uint8Array,
  fields: Record<string, string> = {},
): Promise<Reply<T>> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  form.set('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), 'guests.bin');
  const response = await fetch(`${t.url}/api/v1${path}`, {
    method: 'POST',
    headers: {
      origin: t.config.webOrigin,
      'x-csrf-token': client.csrf ?? '',
      cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
    },
    body: form,
  });
  return {
    status: response.status,
    body: (await response.json()) as T,
    headers: response.headers,
  };
}

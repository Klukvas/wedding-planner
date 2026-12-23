import type { AcceptInviteDto, InviteDto } from '@wp/core/contracts/team';
import { readFileMail } from '../../src/providers/mail/file.js';
import { nextIp, ok } from './fixtures.js';
import { weddingInput, type Client, type TestApp } from './harness.js';

export interface Person {
  client: Client;
  userId: string;
  email: string;
}

let serial = 0;

export async function person(t: TestApp, name: string, verified = true): Promise<Person> {
  serial += 1;
  const email = `${name}-${serial}@example.test`;
  const client = t.client({ ip: nextIp() });
  const userId = await client.register(email);
  if (verified) await verify(t, userId);
  return { client, userId, email };
}

export const verify = (t: TestApp, userId: string) =>
  t.db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });

export type StudioPlan = 'studio_start' | 'studio_pro' | 'studio_brand';

export interface Studio extends Person {
  studioId: string;
  base: string;
}

export async function subscribe(
  t: TestApp,
  studioId: string,
  planKey: StudioPlan = 'studio_brand',
): Promise<void> {
  await t.db.studioSubscription.deleteMany({ where: { studioId } });
  serial += 1;
  await t.db.studioSubscription.create({
    data: {
      studioId,
      planKey,
      interval: 'month',
      currency: 'USD',
      status: 'active',
      provider: 'fake',
      providerSubscriptionId: `sub_${serial}`,
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    },
  });
}

export const lapse = (t: TestApp, studioId: string) =>
  t.db.studioSubscription.updateMany({
    where: { studioId },
    data: { status: 'expired', currentPeriodEnd: new Date(Date.now() - 86_400_000) },
  });

export async function studio(
  t: TestApp,
  planKey: StudioPlan | null = 'studio_brand',
): Promise<Studio> {
  const owner = await person(t, 'owner');
  const created = await ok(
    owner.client.post<{ id: string }>('/studios', { name: 'Весільна Студія', isVenue: false }),
    201,
  );
  if (planKey) await subscribe(t, created.id, planKey);
  return { ...owner, studioId: created.id, base: `/studios/${created.id}` };
}

export async function studioWedding(s: Studio, input: object = {}): Promise<string> {
  const wedding = await ok(
    s.client.post<{ id: string }>(`${s.base}/weddings`, { ...weddingInput, ...input }),
    201,
  );
  return wedding.id;
}

/** The token from the latest invitation mailed to the address, waiting for the `count`-th one. */
export async function mailedToken(t: TestApp, email: string, count = 1): Promise<string> {
  for (let tries = 0; tries < 200; tries += 1) {
    // Registration mail goes to the same address, so only invitation links count.
    const links = (await readFileMail(t.mailDir, email)).flatMap((mail) => {
      const link = /\/join\/([A-Za-z0-9_-]+)/.exec(mail.text);
      return link ? [link[1]!] : [];
    });
    if (links.length >= count) return links.at(-1)!;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`No invitation for ${email}`);
}

export const accept = (who: Person, token: string, studioId?: string) =>
  who.client.post<AcceptInviteDto>('/team-invites/accept', { token, studioId });

/** Invites `who` into a wedding or a studio team and lets them accept. */
export async function join(
  t: TestApp,
  inviter: Person,
  path: string,
  who: Person,
  body: object = {},
): Promise<InviteDto> {
  const invite = await ok(inviter.client.post<InviteDto>(path, { email: who.email, ...body }), 201);
  await ok(accept(who, await mailedToken(t, who.email)));
  return invite;
}

export const weddingTeam = (weddingId: string) => `/weddings/${weddingId}/team/invites`;

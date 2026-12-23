import { unlinkHoldEnd } from '@wp/core/policy';
import type { DbClient } from '@wp/db';

/**
 * Until when the couple cannot detach the studio, or null. It covers the whole couple: a
 * partner brought in by the account that a studio member planted must not get around it.
 */
export async function unlinkHeldUntil(
  client: DbClient,
  weddingId: string,
  studioId: string,
  now = new Date(),
): Promise<Date | null> {
  const latest = await client.teamInvite.findFirst({
    where: { weddingId, studioId, kind: 'couple', studioRole: 'member', acceptedAt: { not: null } },
    orderBy: { acceptedAt: 'desc' },
    select: { acceptedAt: true },
  });
  const end = latest?.acceptedAt && unlinkHoldEnd(latest.acceptedAt);
  return end && end > now ? end : null;
}

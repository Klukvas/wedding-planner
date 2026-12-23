/** Where a helper's access came from. */
import type { DbClient } from '@wp/db';

export interface HelperGrant {
  /** The studio that issued the invitation; null when the couple did. */
  studioId: string | null;
  invitedByUserId: string | null;
}

/**
 * The latest helper invitation a person accepted says whose access they hold now. Keyed by
 * `${weddingId}:${userId}`.
 */
export async function helperGrants(
  client: DbClient,
  weddingIds: readonly string[],
): Promise<Map<string, HelperGrant>> {
  const accepted = await client.teamInvite.findMany({
    where: { weddingId: { in: [...weddingIds] }, kind: 'helper', acceptedByUserId: { not: null } },
    orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
    select: { weddingId: true, acceptedByUserId: true, studioId: true, invitedByUserId: true },
  });
  return new Map(
    accepted.map(({ weddingId, acceptedByUserId, ...grant }) => [
      grantKey(weddingId!, acceptedByUserId!),
      grant,
    ]),
  );
}

export const grantKey = (weddingId: string, userId: string) => `${weddingId}:${userId}`;

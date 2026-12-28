import type { Prisma } from '@wp/db';
import type { Tx } from '../../infra/transaction.js';

/** The caller holds the wedding lock. Replay must never create another journal entry. */
export async function eraseDayContacts(
  tx: Tx,
  weddingId: string,
  filter: Prisma.DayContactWhereInput,
  removal: { at: Date; requestedByUserId?: string } | 'replay',
): Promise<number> {
  const where = { ...filter, weddingId };
  if (removal === 'replay') return (await tx.dayContact.deleteMany({ where })).count;
  const contacts = await tx.dayContact.findMany({ where, select: { id: true, guestId: true } });
  if (!contacts.length) return 0;
  const { count } = await tx.dayContact.deleteMany({
    where: { ...where, id: { in: contacts.map((contact) => contact.id) } },
  });
  if (count !== contacts.length) throw new Error('Contact removal changed under the wedding lock');
  await tx.deletionRequest.createMany({
    data: contacts.map(({ id, guestId }) => ({
      kind: 'day_contact' as const,
      weddingId,
      guestId,
      dayContactId: id,
      requestedByUserId: removal.requestedByUserId ?? null,
      executeAt: removal.at,
      executedAt: removal.at,
    })),
  });
  return count;
}

export function eraseCopiedDayContacts(
  tx: Tx,
  weddingId: string,
  guestIds: readonly string[],
  at: Date,
  requestedByUserId?: string,
): Promise<number> {
  return eraseDayContacts(
    tx,
    weddingId,
    { guestId: { in: [...guestIds] } },
    { at, requestedByUserId },
  );
}

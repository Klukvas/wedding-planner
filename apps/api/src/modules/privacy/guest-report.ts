/**
 * The data report of one guest for someone who may see diets but not the guest list: the
 * name, the diet note with its consent and the history of the diet field, nothing else.
 */
import type { ResponseChange } from '@wp/core/contracts/rsvp';
import type { Tx } from '../../infra/transaction.js';

const NOTE = {
  text: true,
  consentAt: true,
  consentSource: true,
  consentVersion: true,
  consentLocale: true,
  withdrawnAt: true,
} as const;

/** Null when the guest is deleted or has no diet record, so other ids reveal no name. */
export async function dietReport(tx: Tx, weddingId: string, guestId: string) {
  const guest = await tx.guest.findFirst({
    where: { id: guestId, weddingId, deletedAt: null },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      householdId: true,
      dietaryNote: { select: NOTE },
    },
  });
  if (!guest) return null;
  const revisions = await tx.responseRevision.findMany({
    where: { householdId: guest.householdId },
    orderBy: { seq: 'asc' },
    select: { createdAt: true, actorType: true, changes: true },
  });
  const history = revisions.flatMap((revision) =>
    (revision.changes as ResponseChange[])
      .filter((change) => change.guestId === guestId && change.field === 'dietary')
      .map((change) => ({
        at: revision.createdAt,
        by: revision.actorType,
        field: change.field,
        from: change.from ?? null,
        to: change.to ?? null,
      })),
  );
  const note = guest.dietaryNote;
  if (!note && history.length === 0) return null;
  const withdrawals = await tx.deletionRequest.findMany({
    where: { kind: 'dietary_withdrawal', guestId },
    orderBy: { executedAt: 'asc' },
    select: { executedAt: true, requestedByUserId: true },
  });
  return {
    guest: { id: guest.id, firstName: guest.firstName, lastName: guest.lastName },
    dietary: note,
    consentLog: {
      current: note && {
        consentAt: note.consentAt,
        consentVersion: note.consentVersion,
        consentSource: note.consentSource,
        consentLocale: note.consentLocale,
        withdrawnAt: note.withdrawnAt,
      },
      withdrawals: withdrawals.map((w) => ({
        at: w.executedAt,
        by: w.requestedByUserId ? 'couple' : 'guest',
      })),
      changes: history,
    },
    history,
  };
}

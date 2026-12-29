/**
 * The removals themselves, inside the caller's transaction. Each is harmless when repeated,
 * because a restored backup gets the deletion journal replayed over it. Storage objects are
 * the caller's job after commit: the functions return what to remove.
 */
import { AppError } from '@wp/core/errors';
import type { Plans } from '../../infra/plans.js';
import { orphanFiles } from '../../infra/stored-files.js';
import { lockHouseholds, lockWedding, type Tx } from '../../infra/transaction.js';
import { lockStudioRow } from '../billing/effects.js';
import { releaseGuestSeats } from '../seating/release.js';
import { eraseDayContacts } from './day-contacts.js';
import { DATA_REMOVED, dropDietExports } from './diet-exports.js';

export interface StorageCleanup {
  keys: string[];
  prefixes: string[];
}

export const nothing = (): StorageCleanup => ({ keys: [], prefixes: [] });

/** Provider events carry the ids we sent along; their contents go with what they name. */
const forgetEvents = (tx: Tx, id: string) => tx.$executeRaw`
  UPDATE "WebhookEvent" SET "payload" = '{}'::jsonb
  WHERE position(${id} in "payload"::text) > 0`;

export async function eraseWedding(
  tx: Tx,
  weddingId: string,
  removal: { at: Date; requestedByUserId?: string } | 'replay',
): Promise<StorageCleanup> {
  await lockWedding(tx, weddingId);
  if (removal !== 'replay') await eraseDayContacts(tx, weddingId, {}, removal);
  const files = await tx.storedFile.findMany({
    where: { weddingId },
    select: { storageKey: true },
  });
  await orphanFiles(tx, { weddingId });
  await tx.wedding.deleteMany({ where: { id: weddingId } });
  await forgetEvents(tx, weddingId);
  return { keys: files.map((f) => f.storageKey), prefixes: [`weddings/${weddingId}`] };
}

interface Change {
  guestId: string | null;
}

/** Takes the person out of the history of their household. */
async function scrubHistory(tx: Tx, householdId: string, guestId: string): Promise<void> {
  const rows = await tx.responseRevision.findMany({ where: { householdId } });
  for (const row of rows) {
    const changes = row.changes as unknown as Change[];
    const kept = changes.filter((change) => change.guestId !== guestId);
    if (kept.length === changes.length) continue;
    if (kept.length === 0) await tx.responseRevision.delete({ where: { id: row.id } });
    else {
      await tx.responseRevision.update({
        where: { id: row.id },
        data: { changes: kept as object[] },
      });
    }
  }
}

/** Names stay in the activity log as the label of a guest who answered; take those out. */
const unname = (tx: Tx, weddingId: string, label: string) =>
  tx.activityLog.updateMany({
    where: { weddingId, actorType: 'guest', actorLabel: label },
    data: { actorLabel: null },
  });

/**
 * Printed documents name guests; they can be made again. A file is expired before it is removed,
 * so the cleanup scan finishes what a dying process left. A job still rendering finds its row
 * gone and throws its file away.
 */
async function dropExports(tx: Tx, weddingId: string): Promise<StorageCleanup> {
  const where = { weddingId, purpose: 'export' as const, deletedAt: null };
  const files = await tx.storedFile.findMany({ where, select: { storageKey: true } });
  await tx.storedFile.updateMany({ where, data: { expiresAt: new Date() } });
  await tx.exportJob.deleteMany({
    where: {
      weddingId,
      OR: [
        // Those that held diet notes stay in the list, to say why their file is gone.
        { fileId: { not: null }, containsSensitive: false },
        { status: { in: ['queued', 'running'] } },
      ],
    },
  });
  return { keys: files.map((f) => f.storageKey), prefixes: [] };
}

/** Removes one person entirely; a household left empty goes with them. null: nobody to remove. */
export async function eraseGuest(
  tx: Tx,
  weddingId: string,
  guestId: string,
  removal: { at: Date; requestedByUserId: string; confirmedDayContacts: number } | 'replay',
): Promise<StorageCleanup | null> {
  // A live request already locked the wedding to recheck the caller's right to erase.
  if (removal === 'replay') await lockWedding(tx, weddingId);
  else {
    const dayContacts = await tx.dayContact.count({ where: { weddingId, guestId } });
    if (dayContacts > removal.confirmedDayContacts) {
      throw new AppError('confirmation_required', 'Data would be lost', { dayContacts });
    }
  }
  await eraseDayContacts(tx, weddingId, { guestId }, removal);
  const found = await tx.guest.findFirst({ where: { id: guestId, weddingId } });
  if (!found) return null;
  await dropDietExports(tx, weddingId);
  const exports = await dropExports(tx, weddingId);
  await lockHouseholds(tx, [found.householdId]);
  const household = await tx.household.findUniqueOrThrow({
    where: { id: found.householdId },
    include: { guests: { orderBy: { position: 'asc' } } },
  });
  await releaseGuestSeats(tx, weddingId, [guestId]);
  await tx.guest.delete({ where: { id: guestId } });

  const others = household.guests.filter((g) => g.id !== guestId);
  const named = [found.firstName, found.lastName].some(
    (part) => part && household.name.includes(part),
  );
  if (others.length === 0) {
    await tx.household.delete({ where: { id: household.id } });
    await unname(tx, weddingId, household.name);
    return exports;
  }
  await scrubHistory(tx, household.id, guestId);
  if (named) {
    const name = others.map((g) => g.firstName).join(', ');
    await tx.household.update({
      where: { id: household.id },
      data: { name, version: { increment: 1 } },
    });
    await unname(tx, weddingId, household.name);
  }
  return exports;
}

export async function withdrawNote(
  tx: Tx,
  weddingId: string,
  guestId: string,
  at: Date,
): Promise<StorageCleanup> {
  // A consent given after the withdrawal is a new one and stays.
  await tx.dietaryNote.updateMany({
    where: { guestId, text: { not: null }, consentAt: { lte: at } },
    data: { text: null, withdrawnAt: at },
  });
  return { keys: await dropDietExports(tx, weddingId, at), prefixes: [] };
}

/**
 * What retention removes some months after the wedding: special-category notes, contacts,
 * messages and exported files. Names and answers stay with the couple.
 */
export async function purgeWedding(
  tx: Tx,
  weddingId: string,
  before: Date,
  mode: 'live' | 'replay',
): Promise<StorageCleanup> {
  await lockWedding(tx, weddingId);
  const old = { weddingId, createdAt: { lte: before } };
  await eraseDayContacts(
    tx,
    weddingId,
    { createdAt: old.createdAt, guestId: { not: null } },
    mode === 'live' ? { at: before } : 'replay',
  );
  await tx.dietaryNote.deleteMany({ where: old });
  await tx.household.updateMany({
    where: old,
    data: { phoneE164: null, email: null, note: null },
  });
  await tx.guest.updateMany({ where: old, data: { logisticsNote: null } });
  await tx.householdMessage.deleteMany({ where: old });
  // A waiting guest list holds contacts too; whoever was importing reads the file again.
  await tx.importPreview.deleteMany({ where: { weddingId } });
  const dropped = await dropDietExports(tx, weddingId, before);
  await tx.exportJob.deleteMany({
    where: { ...old, OR: [{ errorCode: null }, { errorCode: { not: DATA_REMOVED } }] },
  });
  // The rows stay until the storage let go of the objects. Those with diet notes are marked.
  const exports = { ...old, purpose: 'export' as const, containsSensitive: false, deletedAt: null };
  const files = await tx.storedFile.findMany({ where: exports, select: { storageKey: true } });
  await tx.storedFile.updateMany({ where: exports, data: { expiresAt: new Date() } });
  await tx.wedding.updateMany({ where: { id: weddingId }, data: { purgedAt: before } });
  return { keys: [...dropped, ...files.map((f) => f.storageKey)], prefixes: [] };
}

/** Ends the links, keeping what the couples are entitled to, and removes the studio. */
export async function eraseStudio(
  tx: Tx,
  plans: Plans,
  studioId: string,
  at: Date,
): Promise<StorageCleanup> {
  await lockStudioRow(tx, studioId);
  await plans.recordStudioCover(at, studioId, tx);
  const links = await tx.weddingStudioLink.findMany({
    where: { studioId, unlinkedAt: null },
    select: { id: true, fullProvidedAt: true, wedding: { select: { date: true } } },
  });
  for (const link of links) {
    await tx.weddingStudioLink.update({
      where: { id: link.id },
      data: {
        unlinkedAt: at,
        dateAtUnlink: link.wedding.date,
        fullAccessAtUnlink: link.fullProvidedAt !== null,
      },
    });
  }
  await orphanFiles(tx, { studioId });
  await tx.studio.deleteMany({ where: { id: studioId } });
  return { keys: [], prefixes: [`studios/${studioId}`] };
}

/** The user row and everything that names the person; memberships and sessions cascade. */
export async function eraseUser(tx: Tx, userId: string): Promise<void> {
  const user = await tx.user.findUnique({ where: { id: userId } });
  if (!user) return;
  await tx.teamInvite.deleteMany({ where: { email: user.email } });
  // A studio starts with its founder's address as the contact, and may outlive the account.
  await tx.studio.updateMany({
    where: { contactEmail: { equals: user.email, mode: 'insensitive' } },
    data: { contactEmail: null },
  });
  await forgetEvents(tx, userId);
  await tx.activityLog.updateMany({ where: { actorUserId: userId }, data: { actorLabel: null } });
  await tx.user.delete({ where: { id: userId } });
}

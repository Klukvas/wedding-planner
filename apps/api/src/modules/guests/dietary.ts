import type { Locale } from '@wp/config/locales';
import { DIETARY_CONSENT_VERSION } from '@wp/core/contracts/guests';
import type { ConsentSource, Prisma } from '@wp/db';
import { dropDietExports } from '../privacy/diet-exports.js';

type Tx = Prisma.TransactionClient;

export interface DietaryEntry {
  weddingId: string;
  guestId: string;
  text: string;
  source: ConsentSource;
  userId?: string;
  locale: Locale;
}

/**
 * The only writer of dietary text. Call it only after the consent box was ticked. Returns
 * whether the stored text changed.
 */
export async function saveDietary(tx: Tx, entry: DietaryEntry): Promise<boolean> {
  const current = await tx.dietaryNote.findUnique({ where: { guestId: entry.guestId } });
  if (current?.text === entry.text) return false;
  const data = {
    text: entry.text,
    consentAt: new Date(),
    consentVersion: DIETARY_CONSENT_VERSION,
    consentSource: entry.source,
    consentByUserId: entry.userId ?? null,
    consentLocale: entry.locale,
    withdrawnAt: null,
  };
  await tx.dietaryNote.upsert({
    where: { guestId: entry.guestId },
    create: { ...data, weddingId: entry.weddingId, guestId: entry.guestId },
    update: data,
  });
  return true;
}

export interface DietaryWithdrawal {
  weddingId: string;
  guestId: string;
  userId?: string;
}

/**
 * Erases the text, with every stored file made with it, and keeps the fact of withdrawal. The deletion journal is replayed after a
 * restore, so an old backup cannot bring the text back. Returns whether there was anything.
 * After the commit the caller removes the files (DietExports).
 */
export async function withdrawDietary(tx: Tx, entry: DietaryWithdrawal): Promise<boolean> {
  const now = new Date();
  const { count } = await tx.dietaryNote.updateMany({
    where: { guestId: entry.guestId, text: { not: null } },
    data: { text: null, withdrawnAt: now },
  });
  if (count === 0) return false;
  await dropDietExports(tx, entry.weddingId);
  await tx.deletionRequest.create({
    data: {
      kind: 'dietary_withdrawal',
      weddingId: entry.weddingId,
      guestId: entry.guestId,
      requestedByUserId: entry.userId,
      executeAt: now,
      executedAt: now,
    },
  });
  return true;
}

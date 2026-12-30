import type { Locale } from '@wp/config/locales';
import { AppError } from '@wp/core/errors';
import {
  DIETARY_CONSENT_VERSIONS,
  LEGACY_DIETARY_CONSENT_VERSION,
} from '@wp/core/guests/consent-versions';
import type { ConsentSource, Prisma } from '@wp/db';
import { dropDietExports } from '../privacy/diet-exports.js';

type Tx = Prisma.TransactionClient;

export interface DietaryEntry {
  weddingId: string;
  guestId: string;
  text: string;
  source: ConsentSource;
  userId?: string;
  /** Language of the consent text that was on the screen. */
  locale: Locale;
  /** Name of that text; an older page sends none. */
  consentVersion?: string;
}

function acceptedVersion(source: ConsentSource, version: string | undefined): string {
  if (version === undefined) return LEGACY_DIETARY_CONSENT_VERSION;
  if (!DIETARY_CONSENT_VERSIONS[source].includes(version))
    throw new AppError('consent_text_changed');
  return version;
}

/**
 * The only writer of dietary text. Call it only after the consent box was ticked. Returns
 * whether the stored text changed.
 */
export async function saveDietary(tx: Tx, entry: DietaryEntry): Promise<boolean> {
  // Checked before the stored text is read, so a refusal never tells whether a text matched.
  const consentVersion = acceptedVersion(entry.source, entry.consentVersion);
  const current = await tx.dietaryNote.findUnique({ where: { guestId: entry.guestId } });
  if (current?.text === entry.text) return false;
  const data = {
    text: entry.text,
    consentAt: new Date(),
    consentVersion,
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

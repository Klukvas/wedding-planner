import { IMAGE_FORMATS, widthsFor } from '@wp/core/site/media';
import type { Db } from '@wp/db';

export interface Row {
  purpose: string;
  storageKey: string;
  weddingId: string | null;
  studioId: string | null;
  deletedAt: unknown;
  expiresAt: unknown;
}

const picture = /^weddings\/([\w-]+)\/site\/[\w-]+\/([1-9]\d{0,3})\.(webp|avif)$/;
const logo = /^studios\/([\w-]+)\/logo\/[\w-]+\.png$/;
const contract = /^weddings\/([\w-]+)\/contracts\/[\w-]+\.(pdf|docx|png|jpg)$/;

export function isUpload(key: string): boolean {
  return key.length <= 501 && (picture.test(key) || logo.test(key) || contract.test(key));
}

// An unrecognised active row must fail coverage, never silently shrink the backup.
export function active(rows: Row[]) {
  const keys = new Set<string>();
  const required = new Map<string, string[]>();
  for (const row of rows) {
    const { purpose, storageKey: key, weddingId, studioId } = row;
    if (row.deletedAt !== null || row.expiresAt !== null || (!weddingId && !studioId)) continue;
    if (purpose === 'site_photo' || purpose === 'ai_image') {
      const match = picture.exec(key);
      const width = Number(match?.[2]);
      if (!match || match[1] !== weddingId || match[3] !== 'webp' || width > 1600)
        throw new Error();
      const folder = key.slice(0, key.lastIndexOf('/') + 1);
      const variants = (w: number) => IMAGE_FORMATS.map((f) => `${folder}${w}.${f}`);
      required.set(key, variants(width));
      for (const variant of widthsFor(width).flatMap(variants)) keys.add(variant);
    } else if (purpose === 'vendor_contract' || purpose === 'studio_logo') {
      const valid =
        purpose === 'studio_logo'
          ? logo.exec(key)?.[1] === studioId
          : contract.exec(key)?.[1] === weddingId;
      if (!valid) throw new Error();
      required.set(key, [key]);
      keys.add(key);
    }
  }
  return { keys, required };
}

export async function live(db: Db) {
  // Older workers may not know every purpose in a newer database.
  return active(
    await db.$queryRaw<Row[]>`
    SELECT "purpose"::text AS purpose, "storageKey", "weddingId", "studioId", "deletedAt", "expiresAt"
    FROM "StoredFile" WHERE "deletedAt" IS NULL AND "expiresAt" IS NULL`,
  );
}

export function coverage(
  rows: Row[],
  entries: { key: string }[],
  current: ReturnType<typeof active>,
) {
  const copied = new Set(entries.map(({ key }) => key));
  let gone = 0;
  const absent = new Set<string>();
  for (const [key, required] of active(rows).required) {
    if (required.every((variant) => copied.has(variant))) continue;
    // Still active, yet live storage had no file to copy: the set must name what it lacks.
    if (current.keys.has(key)) {
      for (const variant of required) if (!copied.has(variant)) absent.add(variant);
    } else gone++;
  }
  return { gone, absent: [...absent].sort() };
}

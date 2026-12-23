import type { LocalizedText } from '@wp/core/contracts/events';
import type { FeedDto, FeedEntryDto, ResponseChange } from '@wp/core/contracts/rsvp';
import type { DbClient } from '@wp/db';

export async function feedEntries(
  db: DbClient,
  weddingId: string,
  limit: number,
  before?: number,
): Promise<FeedEntryDto[]> {
  const rows = await db.responseRevision.findMany({
    where: { weddingId, ...(before ? { seq: { lt: before } } : {}) },
    orderBy: { seq: 'desc' },
    take: limit,
    include: { household: { select: { name: true } } },
  });
  return rows.map((row) => ({
    seq: row.seq,
    createdAt: row.createdAt.toISOString(),
    actorType: row.actorType,
    householdId: row.householdId,
    householdName: row.household.name,
    changes: row.changes as unknown as ResponseChange[],
  }));
}

/** That a note exists is dietary data too, so it needs the same permission. */
export function visibleEntries(entries: FeedEntryDto[], dietary: boolean): FeedEntryDto[] {
  if (dietary) return entries;
  return entries
    .map((entry) => ({ ...entry, changes: entry.changes.filter((c) => c.field !== 'dietary') }))
    .filter((entry) => entry.changes.length > 0);
}

/** Counts what the caller can see: an entry about dietary data only is not there for some. */
async function countUnread(
  db: DbClient,
  weddingId: string,
  seenAt: Date | null,
  dietary: boolean,
): Promise<number> {
  const since = seenAt ? { createdAt: { gt: seenAt } } : {};
  if (dietary) return db.responseRevision.count({ where: { weddingId, ...since } });
  const [row] = await db.$queryRaw<{ unread: number }[]>`
    SELECT count(*)::int AS "unread" FROM "ResponseRevision" r
    WHERE r."weddingId" = ${weddingId}
      AND r."createdAt" > ${seenAt ?? new Date(0)}
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(r."changes") AS change
        WHERE change->>'field' <> 'dietary'
      )`;
  return row!.unread;
}

export async function feedPage(
  db: DbClient,
  weddingId: string,
  userId: string,
  query: { before?: number; limit: number },
  dietary: boolean,
): Promise<FeedDto> {
  const [rows, member, events, dishes] = await Promise.all([
    feedEntries(db, weddingId, query.limit + 1, query.before),
    db.weddingMember.findUnique({ where: { weddingId_userId: { weddingId, userId } } }),
    db.event.findMany({ where: { weddingId }, orderBy: { sortOrder: 'asc' } }),
    // Deleted dishes too: older entries still name them.
    db.menuOption.findMany({ where: { weddingId } }),
  ]);
  const entries = rows.slice(0, query.limit);
  const unread = member ? await countUnread(db, weddingId, member.feedSeenAt, dietary) : null;
  return {
    entries: visibleEntries(entries, dietary),
    nextBefore: rows.length > query.limit ? entries.at(-1)!.seq : null,
    unread,
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      title: (e.title ?? null) as LocalizedText | null,
    })),
    dishes: dishes.map((d) => ({ id: d.id, label: d.label as LocalizedText })),
  };
}

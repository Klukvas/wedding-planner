import type { TimelineShareDto } from '@wp/core/contracts/timeline';
import { AppError } from '@wp/core/errors';
import { fromDbDate } from '@wp/core/time';
import { roleShareExpiresAt, roleShareStatus } from '@wp/core/timeline';
import type { DbClient, TimelineShare } from '@wp/db';
import { visibleContacts } from './contact-view.js';

export async function shareCalendar(db: DbClient, weddingId: string, eventId?: string | null) {
  return db.wedding.findUniqueOrThrow({
    where: { id: weddingId },
    select: {
      timezone: true,
      events: {
        where: { weddingId, id: eventId ?? undefined },
        select: { id: true, date: true },
      },
    },
  });
}

type Calendar = Awaited<ReturnType<typeof shareCalendar>>;

function expiry(calendar: Calendar, eventId?: string | null) {
  const events = calendar.events.filter((event) => !eventId || event.id === eventId);
  return roleShareExpiresAt(
    events.map((event) => fromDbDate(event.date)),
    calendar.timezone,
  );
}

export function requireLiveScope(
  calendar: Calendar,
  eventId: string | null | undefined,
  now: Date,
  mode: 'draft' | 'public' | 'create',
) {
  const expiresAt = expiry(calendar, eventId);
  if (!expiresAt || roleShareStatus(expiresAt, now) !== 'active') {
    if (mode === 'create') throw new AppError('stale_version');
    if (mode === 'public') throw new AppError('token_invalid');
    if (eventId && !expiresAt) throw new AppError('not_found');
    throw new AppError('validation_failed');
  }
  return expiresAt;
}

type StateFields = Pick<TimelineShare, 'role' | 'blocks' | 'eventId' | 'revokedAt' | 'keyVersion'>;

export function shareState(
  share: StateFields,
  calendar: Calendar,
  contactCount: number,
  keys: ReadonlyMap<number, string>,
  now: Date,
): Pick<TimelineShareDto, 'expiresAt' | 'status'> {
  const end = share.role ? expiry(calendar, share.eventId) : null;
  let status: TimelineShareDto['status'] = share.role ? roleShareStatus(end, now) : 'active';
  if (
    share.role &&
    (!keys.has(share.keyVersion) ||
      !share.blocks.length ||
      (!contactCount && share.blocks.every((block) => block === 'contacts')))
  ) {
    status = 'unavailable';
  }
  if (share.revokedAt) status = 'revoked';
  return { expiresAt: end?.toISOString() ?? null, status };
}

// Moving a date can reopen an expired link without changing the selection.
export async function sharedContactIds(db: DbClient, weddingId: string) {
  const selections = await db.timelineShareContact.findMany({
    where: {
      share: { weddingId, revokedAt: null, role: { not: null } },
      contact: visibleContacts(weddingId),
    },
    select: { contactId: true },
  });
  return new Set(selections.map(({ contactId }) => contactId));
}

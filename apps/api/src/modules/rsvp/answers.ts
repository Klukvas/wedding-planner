import type { ResponseChange } from '@wp/core/contracts/rsvp';
import { AppError } from '@wp/core/errors';
import type { ActorType, AgeGroup, EventResponse, Guest, Prisma } from '@wp/db';

type Tx = Prisma.TransactionClient;

export interface AnswerEvent {
  id: string;
  menuOptions: { id: string; isChildMenu: boolean }[];
}

export interface Answer {
  eventId: string;
  status: 'pending' | 'attending' | 'declined';
  /** Omitted keeps the current dish. */
  menuOptionId?: string | null;
}

export interface PersonUpdate {
  responses: Answer[];
  firstName?: string;
  lastName?: string;
  ageGroup?: AgeGroup;
  needsTransfer?: boolean;
  needsLodging?: boolean;
}

export interface Author {
  type: ActorType;
  userId?: string;
}

export const fullName = (guest: { firstName: string; lastName: string }) =>
  `${guest.firstName} ${guest.lastName}`.trim();

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', 'Request validation failed', [{ path, message }]);

/**
 * Applies one person's answers and details, for guests and for the couple answering on their
 * behalf, and reports what changed for the history.
 */
export async function applyAnswers(
  tx: Tx,
  author: Author,
  events: readonly AnswerEvent[],
  guest: Guest & { responses: EventResponse[] },
  update: PersonUpdate,
): Promise<ResponseChange[]> {
  const changes: ResponseChange[] = [];
  const note = (
    field: ResponseChange['field'],
    from: string | null,
    to: string | null,
    eventId: string | null = null,
  ) => {
    if (from !== to) {
      changes.push({ guestId: guest.id, guestName: fullName(guest), eventId, field, from, to });
    }
  };

  const details = {
    firstName: update.firstName ?? guest.firstName,
    lastName: update.lastName ?? guest.lastName,
    ageGroup: update.ageGroup ?? guest.ageGroup,
    needsTransfer: update.needsTransfer ?? guest.needsTransfer,
    needsLodging: update.needsLodging ?? guest.needsLodging,
  };
  note('name', fullName(guest), fullName(details));
  note('ageGroup', guest.ageGroup, details.ageGroup);
  note('transfer', String(guest.needsTransfer), String(details.needsTransfer));
  note('lodging', String(guest.needsLodging), String(details.needsLodging));
  if (
    Object.entries(details).some(([key, value]) => guest[key as keyof typeof details] !== value)
  ) {
    await tx.guest.update({ where: { id: guest.id }, data: details });
  }

  const seen = new Set<string>();
  for (const answer of update.responses) {
    const event = events.find((e) => e.id === answer.eventId);
    if (!event) throw invalid('eventId', 'not_invited');
    if (seen.has(event.id)) throw invalid('eventId', 'duplicate_event');
    seen.add(event.id);

    const current = guest.responses.find((r) => r.eventId === event.id);
    let dish: string | null = null;
    if (answer.status === 'attending') {
      const wanted =
        answer.menuOptionId === undefined ? (current?.menuOptionId ?? null) : answer.menuOptionId;
      const option = event.menuOptions.find((o) => o.id === wanted);
      const fits = option && !(option.isChildMenu && details.ageGroup === 'adult');
      // A dish kept from before may have left the menu; a dish asked for now must be valid.
      if (answer.menuOptionId && !fits) throw invalid('menuOptionId', 'dish_not_available');
      dish = fits ? option.id : null;
    }

    const before = current?.status ?? 'pending';
    const beforeDish = current?.menuOptionId ?? null;
    note('status', before, answer.status, event.id);
    note('dish', beforeDish, dish, event.id);
    if (current && before === answer.status && beforeDish === dish) continue;
    const data = {
      status: answer.status,
      menuOptionId: dish,
      source: author.type,
      updatedByUserId: author.userId ?? null,
      respondedAt: answer.status === 'pending' ? null : new Date(),
    };
    await tx.eventResponse.upsert({
      where: { eventId_guestId: { eventId: event.id, guestId: guest.id } },
      create: { ...data, weddingId: guest.weddingId, eventId: event.id, guestId: guest.id },
      update: data,
    });
  }
  return changes;
}

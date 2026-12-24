import type { FeedEntryDto, ResponseChange } from '@wp/core/contracts/rsvp';

/** A `guests.changes` translator, from either the server or the client. */
type Translate = (key: string, values?: Record<string, string>) => string;

const STATUS = { attending: 'yes', declined: 'no', pending: 'waiting' } as const;

export interface ChangeNames {
  event: (eventId: string) => string | undefined;
  dish: (dishId: string) => string | undefined;
}

/**
 * The history of one saved form as short sentences: one per person for their replies, one per
 * other change. Names stay in the nominative, so no language needs to decline them.
 */
export function describeChanges(entry: FeedEntryDto, t: Translate, names: ChangeNames): string[] {
  const lines: string[] = [];
  const replies = new Map<string, string[]>();
  const push = (change: ResponseChange, text: string) => {
    const who = change.guestName;
    lines.push(who ? t('by', { name: who, text }) : text);
  };

  for (const change of entry.changes) {
    const { field, to } = change;
    if (field === 'status') {
      const event = change.eventId ? names.event(change.eventId) : undefined;
      const status = STATUS[to as keyof typeof STATUS];
      if (!event || !status || !change.guestName) continue;
      const list = replies.get(change.guestName) ?? [];
      list.push(t(status, { event }));
      replies.set(change.guestName, list);
    } else if (field === 'dish') {
      const dish = to ? names.dish(to) : undefined;
      if (dish) push(change, t('dish', { dish }));
    } else if (field === 'transfer') {
      push(change, t(to === 'true' ? 'transferYes' : 'transferNo'));
    } else if (field === 'lodging') {
      push(change, t(to === 'true' ? 'lodgingYes' : 'lodgingNo'));
    } else if (field === 'plusOne') {
      // No new name means the companion was taken off the invitation.
      lines.push(
        to ? t('plusOne', { name: to }) : t('plusOneRemoved', { name: change.from ?? '' }),
      );
    } else if (field === 'message') {
      lines.push(t('message'));
    } else if (field === 'dietary') {
      push(change, t(to === 'withdrawn' ? 'dietaryWithdrawn' : 'dietary'));
    } else if (field === 'name') {
      lines.push(t('renamed', { name: to ?? '' }));
    } else if (field === 'ageGroup') {
      push(change, t('ageGroup'));
    }
  }
  const answered = [...replies].map(([name, list]) => t('by', { name, text: list.join(', ') }));
  return [...answered, ...lines];
}

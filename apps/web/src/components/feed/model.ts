import type { FeedEntryDto, ResponseChange } from '@wp/core/contracts/rsvp';

export const FEED_AUTHORS = ['all', 'guest', 'team'] as const;
export type FeedAuthor = (typeof FEED_AUTHORS)[number];
export const FEED_TOPICS = ['all', 'replies', 'people', 'logistics', 'dietary', 'message'] as const;
export type FeedTopic = (typeof FEED_TOPICS)[number];

const TOPIC: Record<ResponseChange['field'], Exclude<FeedTopic, 'all'>> = {
  status: 'replies',
  dish: 'replies',
  plusOne: 'people',
  name: 'people',
  ageGroup: 'people',
  transfer: 'logistics',
  lodging: 'logistics',
  dietary: 'dietary',
  message: 'message',
};

export interface FeedFilters {
  author: FeedAuthor;
  topic: FeedTopic;
  search: string;
}

/** Entries that pass the filters, each holding only the changes of the chosen topic. */
export function filterFeed<T extends FeedEntryDto>(
  entries: readonly T[],
  { author, topic, search }: FeedFilters,
): T[] {
  const needle = search.trim().toLocaleLowerCase();
  return entries.flatMap((entry) => {
    if (author !== 'all' && (entry.actorType === 'guest') !== (author === 'guest')) return [];
    const names = [entry.householdName, ...entry.changes.map((c) => c.guestName ?? '')];
    if (needle && !names.some((n) => n.toLocaleLowerCase().includes(needle))) return [];
    if (topic === 'all') return [entry];
    const changes = entry.changes.filter((c) => TOPIC[c.field] === topic);
    return changes.length > 0 ? [{ ...entry, changes }] : [];
  });
}

/**
 * What to mark as new: the unread entries the page opened with, and whatever arrived since.
 * `entries` are newest first; `head` is the newest one at opening.
 */
export function freshEntries(
  entries: readonly { seq: number }[],
  opened: { unread: number; head: number },
): Set<number> {
  const since = entries.filter((e) => e.seq > opened.head);
  const before = entries.filter((e) => e.seq <= opened.head).slice(0, opened.unread);
  return new Set([...since, ...before].map((e) => e.seq));
}

/** After a guest erasure the cached first page is dropped, so nothing is known until it loads. */
export function feedState(feed: {
  data?: { pages: { entries: unknown[] }[] };
  isError: boolean;
}): 'loading' | 'error' | 'empty' | 'list' {
  if (!feed.data) return feed.isError ? 'error' : 'loading';
  return feed.data.pages.some((page) => page.entries.length) ? 'list' : 'empty';
}

import type { SendFilter, SendRowDto, SkipReason } from '@wp/core/contracts/delivery';
import type { ReminderBoardDto } from '@wp/core/contracts/reminders';
import { channelLinks, type ChannelLinks } from '@wp/core/delivery';

/** The rules of the send board that need no browser. */

export type Purpose = 'invitation' | 'reminder';
export type Channel = 'share' | 'telegram' | 'whatsapp' | 'viber' | 'copy';

/** What any send button needs, whether the household comes from the board or the reminders. */
export interface Target {
  householdId: string;
  name: string;
  url: string | null;
  text: string | null;
  links: ChannelLinks | null;
  phoneE164: string | null;
}

export type ReminderRow = ReminderBoardDto['households'][number];

export type Stage = 'revoked' | 'answered' | 'opened' | 'sent' | 'none';

/** The furthest a household has got. */
export function stageOf(row: SendRowDto): Stage {
  if (row.respondedAt) return 'answered';
  if (row.linkStatus === 'revoked') return 'revoked';
  if (row.firstOpenedAt) return 'opened';
  return row.sentAt ? 'sent' : 'none';
}

/** The API's own filters: each stage includes the ones after it. */
export function matchesFilter(row: SendRowDto, filter: SendFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'not_sent':
      return !row.sentAt;
    case 'sent':
      return Boolean(row.sentAt);
    case 'opened':
      return Boolean(row.firstOpenedAt);
    case 'answered':
      return Boolean(row.respondedAt);
  }
}

export function matchesSearch(
  row: { name: string; guestNames: readonly string[] },
  search: string,
): boolean {
  const needle = search.trim().toLocaleLowerCase();
  return (
    !needle || [row.name, ...row.guestNames].some((v) => v.toLocaleLowerCase().includes(needle))
  );
}

/** Still to be sent by hand, in list order. A withdrawn link is never replaced on the way. */
export const sendQueue = (rows: readonly SendRowDto[]): string[] =>
  rows.filter((r) => !r.sentAt && r.linkStatus !== 'revoked').map((r) => r.householdId);

export const canEmail = (row: SendRowDto) =>
  Boolean(row.email) && !row.emailOptedOut && row.linkStatus !== 'revoked';

/** Whether one of these is still listed only because its letter has not gone yet. */
export const awaitsLetter = (rows: readonly ReminderRow[], ids: readonly string[]) =>
  rows.some((r) => r.reason !== 'email_failed' && ids.includes(r.householdId));

export const chunk = <T>(list: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );

/**
 * The links with the couple's own words instead of the built-in message. Without a link or
 * without own words the row stays as the server made it.
 */
export function withOwnText<T extends Target>(target: T, own: string | undefined): T {
  const text = own?.trim();
  if (!text || !target.url || !target.links) return target;
  return {
    ...target,
    text,
    links: channelLinks({ url: target.url, text }, target.links.share.title, target.phoneE164),
  };
}

export function skippedByReason(
  skipped: readonly { reason: SkipReason }[],
): [SkipReason, number][] {
  const counts = new Map<SkipReason, number>();
  for (const { reason } of skipped) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts];
}

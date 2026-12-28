import type { Locale } from '@wp/config/locales';
import { httpsUrlSchema } from '@wp/core/contracts/common';
import type {
  CreateShareInput,
  PublicAddressDto,
  RoleShareDraft,
  SharePreviewDto,
  TimelineShareBlock,
  TimelineShareRole,
  TimelineShareDto,
} from '@wp/core/contracts/timeline';
import { todayIn } from '@wp/core/time';
import { roleSharePreset } from '@wp/core/timeline';
import { mapLink } from '../invitation/event-details';
import { longDate } from '../../lib/format';
import { missingChoice } from './contact-model';

export function recipientMap(address: PublicAddressDto) {
  const mapUrl = httpsUrlSchema.safeParse(address.mapUrl).data ?? null;
  return mapLink({ ...address, mapUrl });
}

export function currentShare<T extends TimelineShareDto>(share: T, now = Date.now()): T {
  const status =
    share.status === 'active' && share.expiresAt && Date.parse(share.expiresAt) <= now
      ? 'expired'
      : share.status;
  return {
    ...share,
    status,
    url: share.access === 'write' && status === 'active' ? share.url : null,
  };
}

export function closingDate(
  { expiresAt, timezone }: Pick<TimelineShareDto, 'expiresAt' | 'timezone'>,
  locale: Locale,
) {
  return expiresAt ? longDate(todayIn(timezone, new Date(expiresAt)), locale) : '';
}

// The server picks the first moment of the closing day; where midnight is skipped (Santiago,
// Cairo) that is 01:00, so the time is read from the instant, not assumed.
export function closingTime(
  { expiresAt, timezone }: Pick<TimelineShareDto, 'expiresAt' | 'timezone'>,
  locale: Locale,
) {
  if (!expiresAt) return '';
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  }).format(new Date(expiresAt));
}

export function forRole(
  role: TimelineShareRole,
  label: string,
  eventId: string | null,
): RoleShareDraft {
  return { role, label, eventId, blocks: roleSharePreset(role), contactIds: [] };
}

export function toggleBlock(draft: RoleShareDraft, block: TimelineShareBlock): RoleShareDraft {
  const blocks = draft.blocks.includes(block)
    ? draft.blocks.filter((value) => value !== block)
    : [...draft.blocks, block];
  return { ...draft, blocks, contactIds: blocks.includes('contacts') ? draft.contactIds : [] };
}

/**
 * A picked person the current list no longer has. Not while a creation is out: its reply settles
 * the draft it was sent with.
 */
export function vanishedPick(
  contactIds: readonly string[],
  list: { contacts: readonly { id: string }[] } | undefined,
  creating: boolean,
) {
  return !creating && contactIds.some((id) => missingChoice(id, list?.contacts));
}

export function reviewedShare(
  { label, eventId, role, blocks, contactIds }: RoleShareDraft,
  preview: Pick<SharePreviewDto, 'fingerprint'>,
  requestId: string,
): CreateShareInput {
  return {
    label: label.trim(),
    eventId,
    role,
    blocks,
    contactIds,
    fingerprint: preview.fingerprint,
    requestId,
  };
}

// A retry after an uncertain creation returns the row made back then without comparing it to
// the preview; what the recipient sees now has to be shown again if it moved on since.
export async function recoveryCheck(
  reviewed: Pick<SharePreviewDto, 'fingerprint'>,
  current: () => Promise<SharePreviewDto>,
): Promise<{ preview: SharePreviewDto | null; error: unknown } | null> {
  try {
    const preview = await current();
    return preview.fingerprint === reviewed.fingerprint ? null : { preview, error: null };
  } catch (error) {
    return { preview: null, error };
  }
}

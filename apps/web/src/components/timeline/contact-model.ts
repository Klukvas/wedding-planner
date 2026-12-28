import type {
  DayContactDto,
  DayContactRole,
  GuestContactSourceDto,
  VendorContactSourceDto,
} from '@wp/core/contracts/day-contacts';
import type { TimelineItemDto } from '@wp/core/contracts/timeline';
import { phoneDigits } from '@wp/core/delivery';
import { ApiError } from '../../lib/api/error';

export interface ContactEdit {
  contact?: DayContactDto;
  role?: DayContactRole;
  eventId?: string;
}

export type Candidate = GuestContactSourceDto | VendorContactSourceDto;
export type ContactEvent = { id: string; name: string; date: string };

export function copiedSource(source: 'guest' | 'vendor', candidate: Candidate) {
  const { id, name, phoneE164 } = candidate;
  return source === 'guest'
    ? { source, guestId: id, name, phoneE164 }
    : {
        source,
        vendorId: id,
        name,
        phoneE164,
        sourceCompany: 'company' in candidate ? candidate.company : null,
      };
}

// Retrying with the request id of an erased contact is refused for good; picking the source
// again would send the same id, so only a new form helps.
export function erasedOnCreate(error: unknown) {
  return (
    error instanceof ApiError &&
    error.code === 'stale_version' &&
    (error.details as { erased?: unknown } | undefined)?.erased === true
  );
}

export function needsShareConfirmation(error: unknown) {
  return error instanceof ApiError && error.code === 'active_share_confirmation_required';
}

export function contactRemoval(
  version: number,
  inActiveShare: boolean,
  error: unknown,
  body: string,
  warning: string,
) {
  const shared = inActiveShare || needsShareConfirmation(error);
  return {
    description: shared ? `${body} ${warning}` : body,
    query: `?version=${version}${shared ? '&confirmActiveShare=true' : ''}`,
  };
}

// A missing list during an outage cannot establish that the selected record was removed.
export function missingChoice(
  id: string | null | undefined,
  choices: readonly { id: string }[] | undefined,
) {
  return id != null && choices !== undefined && !choices.some((choice) => choice.id === id);
}

export function editorEvent<T extends { id: string; startTime: string }>(
  id: string | undefined,
  timeline: readonly { id: string }[],
  events: readonly T[],
) {
  return timeline.some((event) => event.id === id)
    ? events.find((event) => event.id === id && event.startTime)
    : undefined;
}

export function callHref(phone: string | null | undefined) {
  const digits = phoneDigits(phone);
  return digits ? `tel:+${digits}` : null;
}

export function matchesSource(candidate: Candidate, search: string) {
  const digits = search.replace(/\D/g, '');
  if (digits && /^[+\d\s().-]+$/.test(search) && candidate.phoneE164?.includes(digits)) return true;
  const text = [candidate.name, 'company' in candidate && candidate.company, candidate.phoneE164]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return search
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function itemDetails(
  item: Pick<TimelineItemDto, 'location' | 'responsible' | 'responsibleContact'>,
) {
  const linked = item.responsibleContact?.name;
  return [item.location, item.responsible?.trim() === linked ? null : item.responsible, linked]
    .filter(Boolean)
    .join(' · ');
}

// The schedule and the contact list are separate answers; a call needs both to name the same
// person, so a renamed or replaced contact never pairs one name with another number.
export function responsibleCall(
  linked: TimelineItemDto['responsibleContact'],
  contacts: ReadonlyMap<string, { name: string; phoneE164: string | null }>,
) {
  const contact = linked && contacts.get(linked.id);
  return contact && contact.name === linked.name ? contact : null;
}

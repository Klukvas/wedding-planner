import type { Locale } from '@wp/config/locales';
import type { CreateGuestInput, GuestDto, HouseholdDto } from '@wp/core/contracts/guests';
import { parseTags } from './tags';
import type { AgeGroup, Side } from './model';

/**
 * The household form as data, and the rules that keep a save from undoing what happened while
 * it was open: only what was changed here is sent, and a newer household is folded in field by
 * field. Pure, so those rules are tested without a browser.
 */
export interface GuestDraft {
  key: string;
  id?: string;
  firstName: string;
  lastName: string;
  ageGroup: AgeGroup;
  side: Side | 'none';
  groupName: string;
  tags: string;
  needsTransfer: boolean;
  needsLodging: boolean;
  logisticsNote: string;
  dietary: string;
  consent: boolean;
}

export interface HouseholdDraft {
  name: string;
  phone: string;
  email: string;
  locale: Locale | 'auto';
  note: string;
  plusOnes: number;
  eventIds: string[];
  guests: GuestDraft[];
}

export interface SavedDraft {
  initial: HouseholdDraft;
  draft: HouseholdDraft;
  submitted?: HouseholdDraft;
  stored?: HouseholdDto;
}

// The latest server response may include people added elsewhere. Only compare with
// people this form actually submitted, keeping diet and consent out of tab storage.
export function saveDraftFields(
  initial: HouseholdDraft,
  draft: HouseholdDraft,
  submitted: HouseholdDraft,
  stored?: HouseholdDto,
): SavedDraft {
  const clean = (value: HouseholdDraft) => ({
    ...value,
    guests: value.guests.map((g) => ({ ...g, dietary: '', consent: false })),
  });
  return { initial: clean(initial), draft: clean(draft), submitted: clean(submitted), stored };
}

export const blankGuest = (key: string, from?: GuestDraft): GuestDraft => ({
  key,
  firstName: '',
  // A family usually shares these; retyping them for every member is busywork.
  lastName: from?.lastName ?? '',
  ageGroup: 'adult',
  side: from?.side ?? 'none',
  groupName: from?.groupName ?? '',
  tags: '',
  needsTransfer: false,
  needsLodging: false,
  logisticsNote: '',
  dietary: '',
  consent: false,
});

export const guestDraft = (guest: GuestDto, dietary: string): GuestDraft => ({
  key: guest.id,
  id: guest.id,
  firstName: guest.firstName,
  lastName: guest.lastName,
  ageGroup: guest.ageGroup,
  side: guest.side ?? 'none',
  groupName: guest.groupName ?? '',
  tags: guest.tags.join(', '),
  needsTransfer: guest.needsTransfer,
  needsLodging: guest.needsLodging,
  logisticsNote: guest.logisticsNote ?? '',
  dietary,
  consent: false,
});

export const householdDraft = (
  household: HouseholdDto,
  dietary: ReadonlyMap<string, string> | null,
): HouseholdDraft => ({
  name: household.name,
  phone: household.phoneE164 ?? '',
  email: household.email ?? '',
  locale: household.preferredLocale ?? 'auto',
  note: household.note ?? '',
  plusOnes: household.plusOnesAllowed,
  eventIds: [...household.eventIds],
  guests: household.guests.map((g) => guestDraft(g, dietary?.get(g.id) ?? '')),
});

export const guestBody = (g: GuestDraft): CreateGuestInput => ({
  firstName: g.firstName.trim(),
  lastName: g.lastName.trim(),
  ageGroup: g.ageGroup,
  side: g.side === 'none' ? null : g.side,
  groupName: g.groupName.trim() || null,
  tags: parseTags(g.tags),
  needsTransfer: g.needsTransfer,
  needsLodging: g.needsLodging,
  logisticsNote: g.logisticsNote.trim() || null,
});

export const householdBody = (d: HouseholdDraft) => ({
  name: d.name.trim() || undefined,
  preferredLocale: d.locale === 'auto' ? null : d.locale,
  phone: d.phone.trim() || null,
  email: d.email.trim() || null,
  note: d.note.trim() || null,
  plusOnesAllowed: d.plusOnes,
  eventIds: [...d.eventIds].sort(),
});

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The entries of `after` that differ from `before`; an omitted value is never a change. */
export function changedFields<T extends object>(before: T, after: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => value !== undefined && !same(value, before[key as keyof T]),
    ),
  ) as Partial<T>;
}

const pick = <T>(base: T, mine: T, theirs: T): T => (same(mine, base) ? theirs : mine);

function mergeFields<T extends object>(base: T, mine: T, theirs: T): T {
  return Object.fromEntries(
    Object.keys(theirs).map((key) => {
      const k = key as keyof T;
      return [key, pick(base[k], mine[k], theirs[k])];
    }),
  ) as T;
}

/**
 * The household changed while the form was open: `base` is what the form started from, `mine`
 * what it holds now, `theirs` the household as it is. Untouched fields take the new value,
 * edited ones keep what was typed.
 */
export function rebase(
  base: HouseholdDraft,
  mine: HouseholdDraft,
  theirs: HouseholdDraft,
): HouseholdDraft {
  const { guests: _base, ...baseFields } = base;
  const { guests: _mine, ...myFields } = mine;
  const { guests: _theirs, ...theirFields } = theirs;
  const guests = theirs.guests.flatMap((their) => {
    const before = base.guests.find((g) => g.id === their.id);
    // Added by somebody else meanwhile.
    if (!before) return [their];
    const own = mine.guests.find((g) => g.id === their.id);
    // Removed in this form: stays removed.
    if (!own) return [];
    return [{ ...mergeFields(before, own, their), key: own.key, consent: own.consent }];
  });
  // People typed in here who do not exist on the server yet.
  const added = mine.guests.filter((g) => !g.id);
  return { ...mergeFields(baseFields, myFields, theirFields), guests: [...guests, ...added] };
}

export type RemoteChange =
  | { kind: 'reply'; name: string; eventId: string; status: 'attending' | 'declined' | 'pending' }
  | { kind: 'dish'; name: string; eventId: string }
  | { kind: 'added' | 'removed'; name: string }
  | { kind: 'person'; name: string; fields: ('name' | 'age' | 'transfer' | 'lodging' | 'other')[] }
  | {
      kind: 'household';
      fields: ('contacts' | 'plusOnes' | 'events' | 'message' | 'other')[];
    };

const fullName = (g: { firstName: string; lastName: string }) =>
  `${g.firstName} ${g.lastName}`.trim();

/** What somebody else did to the household between two readings of it. */
export function remoteChanges(before: HouseholdDto, after: HouseholdDto): RemoteChange[] {
  const out: RemoteChange[] = [];
  for (const guest of after.guests) {
    const was = before.guests.find((g) => g.id === guest.id);
    const name = fullName(guest);
    if (!was) {
      out.push({ kind: 'added', name });
      continue;
    }
    for (const response of guest.responses) {
      const old = was.responses.find((r) => r.eventId === response.eventId);
      if ((old?.status ?? 'pending') !== response.status) {
        out.push({ kind: 'reply', name, eventId: response.eventId, status: response.status });
      } else if ((old?.menuOptionId ?? null) !== response.menuOptionId) {
        out.push({ kind: 'dish', name, eventId: response.eventId });
      }
    }
    const fields: Extract<RemoteChange, { kind: 'person' }>['fields'] = [];
    if (fullName(was) !== name) fields.push('name');
    if (was.ageGroup !== guest.ageGroup) fields.push('age');
    if (was.needsTransfer !== guest.needsTransfer) fields.push('transfer');
    if (was.needsLodging !== guest.needsLodging) fields.push('lodging');
    const rest = (g: GuestDto) => [g.side, g.groupName, g.tags, g.logisticsNote];
    if (!same(rest(was), rest(guest))) fields.push('other');
    if (fields.length > 0) out.push({ kind: 'person', name, fields });
  }
  for (const guest of before.guests) {
    if (!after.guests.some((g) => g.id === guest.id)) {
      out.push({ kind: 'removed', name: fullName(guest) });
    }
  }
  const fields: Extract<RemoteChange, { kind: 'household' }>['fields'] = [];
  if (before.phoneE164 !== after.phoneE164 || before.email !== after.email) fields.push('contacts');
  if (before.plusOnesAllowed !== after.plusOnesAllowed) fields.push('plusOnes');
  if (!same([...before.eventIds].sort(), [...after.eventIds].sort())) fields.push('events');
  if (before.message !== after.message) fields.push('message');
  if (
    before.name !== after.name ||
    before.note !== after.note ||
    before.preferredLocale !== after.preferredLocale
  ) {
    fields.push('other');
  }
  if (fields.length > 0) out.push({ kind: 'household', fields });
  return out;
}

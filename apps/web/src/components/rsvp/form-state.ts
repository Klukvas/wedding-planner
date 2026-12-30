import type { GuestViewDto, SubmitRsvpInput } from '@wp/core/contracts/rsvp';
import { guestConsent, isAccepted, type DietaryConsent } from '../../lib/dietary-consent';

/**
 * What the reply form holds, and how it becomes a request. Pure, so the rules that protect a
 * household's answers (three-way merge, consent) are testable without a browser.
 */
export type AgeGroup = GuestViewDto['guests'][number]['ageGroup'];
export type Status = 'attending' | 'declined';

export interface Answer {
  status: Status | null;
  /** Menu option id; empty while nothing is chosen. */
  dish: string;
}

export interface Person {
  key: string;
  /** Null for a companion that was not sent yet. */
  id: string | null;
  isPlusOne: boolean;
  firstName: string;
  lastName: string;
  ageGroup: AgeGroup;
  answers: Record<string, Answer>;
  transfer: boolean;
  lodging: boolean;
  /** New dietary text; what is stored is never sent to the page. */
  dietary: string;
  hasDietary: boolean;
}

export interface Form {
  people: Person[];
  message: string;
  /** The text the box was ticked under; it counts only while that text is shown. */
  consent: DietaryConsent | null;
}

export function formFromView(view: GuestViewDto): Form {
  return {
    message: view.message ?? '',
    consent: null,
    people: view.guests.map((guest) => ({
      key: guest.id,
      id: guest.id,
      isPlusOne: guest.isPlusOne,
      firstName: guest.firstName,
      lastName: guest.lastName,
      ageGroup: guest.ageGroup,
      answers: Object.fromEntries(
        view.events.map((event) => {
          const response = guest.responses.find((r) => r.eventId === event.id);
          return [
            event.id,
            {
              status: !response || response.status === 'pending' ? null : response.status,
              dish: response?.menuOptionId ?? '',
            },
          ];
        }),
      ),
      transfer: guest.needsTransfer,
      lodging: guest.needsLodging,
      dietary: '',
      hasDietary: guest.hasDietary,
    })),
  };
}

export function newCompanion(key: string, eventIds: readonly string[]): Person {
  return {
    key,
    id: null,
    isPlusOne: true,
    firstName: '',
    lastName: '',
    ageGroup: 'adult',
    answers: Object.fromEntries(eventIds.map((id) => [id, { status: null, dish: '' }])),
    transfer: false,
    lodging: false,
    dietary: '',
    hasDietary: false,
  };
}

const pick = <T>(base: T, mine: T, theirs: T): T => (mine === base ? theirs : mine);

/**
 * Someone else in the household replied while this page was open (D14): keep what was changed
 * here, take everything else from the new state.
 */
export function mergeForms(
  base: Form,
  mine: Form,
  theirs: Form,
  companionsLeft: number,
): { form: Form; changedByOthers: string[] } {
  const changedByOthers: string[] = [];
  let consent = mine.consent;
  const people = theirs.people.map((person) => {
    const before = base.people.find((p) => p.id === person.id);
    const own = mine.people.find((p) => p.id === person.id);
    // A withdrawal is not to be undone by a tick given before it.
    if (before?.hasDietary && !person.hasDietary) consent = null;
    if (!before || !own) {
      changedByOthers.push(person.firstName);
      return person;
    }
    const eventIds = Object.keys(person.answers);
    const same = (a: Person, b: Person) =>
      a.firstName === b.firstName &&
      a.ageGroup === b.ageGroup &&
      a.transfer === b.transfer &&
      a.lodging === b.lodging &&
      a.hasDietary === b.hasDietary &&
      eventIds.every(
        (id) =>
          a.answers[id]?.status === b.answers[id]?.status &&
          a.answers[id]?.dish === b.answers[id]?.dish,
      );
    if (!same(before, person)) changedByOthers.push(person.firstName);
    return {
      ...person,
      firstName: pick(before.firstName, own.firstName, person.firstName),
      lastName: pick(before.lastName, own.lastName, person.lastName),
      ageGroup: pick(before.ageGroup, own.ageGroup, person.ageGroup),
      transfer: pick(before.transfer, own.transfer, person.transfer),
      lodging: pick(before.lodging, own.lodging, person.lodging),
      dietary: own.dietary,
      answers: Object.fromEntries(
        eventIds.map((id) => {
          const was = before.answers[id];
          const here = own.answers[id];
          const now = person.answers[id]!;
          return [
            id,
            {
              status: here ? pick(was?.status ?? null, here.status, now.status) : now.status,
              dish: here ? pick(was?.dish ?? '', here.dish, now.dish) : now.dish,
            },
          ];
        }),
      ),
    };
  });
  const added = mine.people.filter((p) => p.id === null).slice(0, Math.max(0, companionsLeft));
  return {
    // Keys in the order of `formFromView`: unsent changes are found by comparing as text.
    form: {
      message: pick(base.message, mine.message, theirs.message),
      consent,
      people: [...people, ...added],
    },
    changedByOthers,
  };
}

export type RsvpBody = Omit<SubmitRsvpInput, 'idempotencyKey'>;

export function toRequest(form: Form, view: GuestViewDto, locale: RsvpBody['locale']): RsvpBody {
  const { shown } = guestConsent(view.studioConnected, locale);
  const consent = isAccepted(form.consent, shown) ? form.consent : null;
  const answers = (person: Person) => ({
    responses: view.events.flatMap((event) => {
      const answer = person.answers[event.id];
      if (!answer?.status) return [];
      const offered = event.menu.some((dish) => dish.id === answer.dish);
      return [
        {
          eventId: event.id,
          status: answer.status,
          menuOptionId: answer.status === 'attending' && offered ? answer.dish : null,
        },
      ];
    }),
    ageGroup: person.ageGroup,
    needsTransfer: person.transfer,
    needsLodging: person.lodging,
    // Without the ticked box the text stays on this page and is never sent.
    ...(consent && person.dietary.trim()
      ? {
          dietary: { text: person.dietary.trim(), consent: true, consentVersion: consent.version },
        }
      : {}),
  });
  const names = (person: Person) => ({
    firstName: person.firstName.trim(),
    lastName: person.lastName.trim(),
  });
  return {
    householdPublicId: view.householdPublicId,
    householdVersion: view.householdVersion,
    locale,
    guests: form.people
      .filter((p) => p.id !== null)
      .map((p) => ({
        guestId: p.id!,
        ...(p.isPlusOne && p.firstName.trim() ? names(p) : {}),
        ...answers(p),
      })),
    plusOnes: form.people.filter((p) => p.id === null).map((p) => ({ ...names(p), ...answers(p) })),
    message: form.message.trim(),
  };
}

/** The part of a reply that may be kept in the browser: diet notes and consent are not. */
export const withoutPrivate = (form: Form): Form => ({
  ...form,
  consent: null,
  people: form.people.map((p) => ({ ...p, dietary: '' })),
});

/** The typed answers in the shape the summary reads, for a reply that could not be sent. */
export const asSummaryPeople = (form: Form) =>
  form.people.map((p) => ({
    id: p.key,
    firstName: p.firstName,
    lastName: p.lastName,
    needsTransfer: p.transfer,
    needsLodging: p.lodging,
    responses: Object.entries(p.answers).map(([eventId, answer]) => ({
      eventId,
      status: answer.status ?? ('pending' as const),
    })),
  }));

export const hasAnyAnswer = (form: Form): boolean =>
  form.people.some((p) => Object.values(p.answers).some((a) => a.status !== null));

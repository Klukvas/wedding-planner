import { shortNames } from '../invitation/text';

export interface SummaryPerson {
  id: string;
  firstName: string;
  lastName: string;
  needsTransfer: boolean;
  needsLodging: boolean;
  responses: readonly { eventId: string; status: 'pending' | 'attending' | 'declined' }[];
}

export interface EventSummary {
  eventId: string;
  attending: string[];
  declined: string[];
  pending: string[];
}

/** Who answered what, per event, by the names the household calls each other. */
export function summarize(eventIds: readonly string[], people: readonly SummaryPerson[]) {
  const names = shortNames(people);
  const named = (list: readonly SummaryPerson[]) => list.map((p) => names.get(p.id)!);
  const events: EventSummary[] = eventIds.map((eventId) => {
    const by = (status: string) =>
      named(
        people.filter(
          (p) => (p.responses.find((r) => r.eventId === eventId)?.status ?? 'pending') === status,
        ),
      );
    return {
      eventId,
      attending: by('attending'),
      declined: by('declined'),
      pending: by('pending'),
    };
  });
  return {
    events,
    transfer: named(people.filter((p) => p.needsTransfer)),
    lodging: named(people.filter((p) => p.needsLodging)),
  };
}

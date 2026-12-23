export type ReplyStatus = 'pending' | 'attending' | 'declined';

export interface CountedGuest {
  ageGroup: 'adult' | 'infant' | 'child' | 'teen';
  responses: { eventId: string; status: ReplyStatus; menuOptionId: string | null }[];
}

export interface CountedHousehold {
  /** Only whether these are set matters. */
  sentAt: Date | string | null;
  firstOpenedAt: Date | string | null;
  eventIds: string[];
  guests: CountedGuest[];
}

export interface CountedEvent {
  id: string;
  /** Dishes currently on the menu; answers naming another one count as "no dish". */
  menuOptionIds: string[];
}

export interface EventCounters {
  eventId: string;
  invited: number;
  opened: number;
  answered: number;
  coming: number;
  notComing: number;
  pending: number;
  children: number;
  childrenComing: number;
  notSent: number;
  byDish: { menuOptionId: string | null; count: number }[];
}

/** Guests per event. An answer counts only while the household is still invited. */
export function countByEvent(
  events: readonly CountedEvent[],
  households: readonly CountedHousehold[],
): EventCounters[] {
  return events.map((event) => {
    const counters: EventCounters = {
      eventId: event.id,
      invited: 0,
      opened: 0,
      answered: 0,
      coming: 0,
      notComing: 0,
      pending: 0,
      children: 0,
      childrenComing: 0,
      notSent: 0,
      byDish: [],
    };
    const dishes = new Map<string | null, number>(event.menuOptionIds.map((id) => [id, 0]));
    for (const household of households) {
      if (!household.eventIds.includes(event.id)) continue;
      for (const guest of household.guests) {
        const response = guest.responses.find((r) => r.eventId === event.id);
        const status = response?.status ?? 'pending';
        const child = guest.ageGroup !== 'adult';
        counters.invited += 1;
        if (household.firstOpenedAt) counters.opened += 1;
        if (!household.sentAt) counters.notSent += 1;
        if (child) counters.children += 1;
        if (status === 'pending') {
          counters.pending += 1;
          continue;
        }
        counters.answered += 1;
        if (status === 'declined') {
          counters.notComing += 1;
          continue;
        }
        counters.coming += 1;
        if (child) counters.childrenComing += 1;
        const chosen = response?.menuOptionId ?? null;
        const dish = chosen && event.menuOptionIds.includes(chosen) ? chosen : null;
        dishes.set(dish, (dishes.get(dish) ?? 0) + 1);
      }
    }
    counters.byDish = [...dishes].map(([menuOptionId, count]) => ({ menuOptionId, count }));
    return counters;
  });
}

import type { LocalizedText } from '@wp/core/contracts/events';
import type { OverviewDto } from '@wp/core/contracts/wedding';
import type { DbClient } from '@wp/db';
import { fromDbDate } from '@wp/core/time';
import { guestStatistics, loadHouseholds } from '../guests/household-view.js';
import { feedEntries, visibleEntries } from '../rsvp/feed.js';

interface Facts {
  daysLeft: number;
  rsvpDeadline: string | null;
  deadlinePassed: boolean;
  withGuests: boolean;
  withDietary: boolean;
}

/** "What is left" is computed from the data itself, never ticked by hand. */
export async function buildOverview(
  db: DbClient,
  weddingId: string,
  facts: Facts,
): Promise<OverviewDto> {
  const households = await loadHouseholds(db, { weddingId, deletedAt: null }, { dietary: false });
  const { events, totals, counters } = await guestStatistics(db, weddingId, households);
  const site = await db.weddingSite.findUnique({ where: { weddingId }, select: { id: true } });

  // Seating is planned for banquets and for any event that already has a floor plan.
  const plans = await db.floorPlan.findMany({ where: { weddingId }, select: { eventId: true } });
  const seatedEvents = new Set([
    ...plans.map((p) => p.eventId),
    ...events.filter((e) => e.kind === 'banquet').map((e) => e.id),
  ]);
  let seated = 0;
  let toSeat = 0;
  for (const household of households) {
    for (const guest of household.guests) {
      for (const response of guest.responses) {
        if (response.status !== 'attending' || !seatedEvents.has(response.eventId)) continue;
        toSeat += 1;
        if (guest.seats.some((s) => s.eventId === response.eventId)) seated += 1;
      }
    }
  }

  const step = (key: OverviewDto['checklist'][number]['key'], done: boolean) => ({
    key,
    done,
    count: null,
    total: null,
  });
  const progress = (
    key: OverviewDto['checklist'][number]['key'],
    count: number,
    total: number,
  ) => ({ key, done: total > 0 && count >= total, count, total });
  const sent = totals.households - totals.notSentHouseholds;

  return {
    daysLeft: facts.daysLeft,
    rsvpDeadline: facts.rsvpDeadline,
    deadlinePassed: facts.deadlinePassed,
    checklist: [
      step('events', events.length > 0),
      step('guests', totals.guests > 0),
      step('deadline', facts.rsvpDeadline !== null),
      step('invitation', site !== null || sent > 0),
      progress('send', sent, totals.households),
      progress('responses', totals.respondedHouseholds, totals.households),
      progress('seating', seated, toSeat),
    ],
    totals,
    events: events.map((event, index) => ({
      ...counters[index]!,
      kind: event.kind,
      title: (event.title ?? null) as LocalizedText | null,
      date: fromDbDate(event.date),
      startTime: event.startTime,
    })),
    latest: facts.withGuests
      ? visibleEntries(await feedEntries(db, weddingId, 10), facts.withDietary)
      : [],
  };
}

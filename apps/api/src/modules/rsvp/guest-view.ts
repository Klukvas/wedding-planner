import { LIMITS } from '@wp/config/limits';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { answersOpen } from '@wp/core/guests/rsvp-state';
import { fromDbDate } from '@wp/core/time';
import type { DbClient } from '@wp/db';
import { eventFields, toMenuOption } from '../events/event-data.js';

export const invitedEvents = (db: DbClient, householdId: string) =>
  db.event.findMany({
    where: { householdInvites: { some: { householdId } } },
    orderBy: [{ sortOrder: 'asc' }, { date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    include: {
      menuOptions: { where: { deletedAt: null }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
    },
  });

/** Everything one household may see: its own people and only the events it is invited to. */
export async function guestView(
  db: DbClient,
  householdId: string,
): Promise<Omit<GuestViewDto, 'brand'>> {
  const household = await db.household.findUniqueOrThrow({
    where: { id: householdId },
    include: {
      wedding: {
        include: {
          // An active link always has its studio; the name is not needed here.
          studioLinks: {
            where: { unlinkedAt: null, studioId: { not: null } },
            select: { id: true },
            take: 1,
          },
        },
      },
      messages: { orderBy: { updatedAt: 'desc' }, take: 1 },
      guests: {
        where: { deletedAt: null },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        include: { responses: true, dietaryNote: { select: { text: true } } },
      },
    },
  });
  const events = await invitedEvents(db, householdId);
  const { wedding } = household;
  const deadline = wedding.rsvpDeadline && fromDbDate(wedding.rsvpDeadline);
  const open = answersOpen({
    deadline,
    weddingDate: fromDbDate(wedding.date),
    timezone: wedding.timezone,
    now: new Date(),
  });
  const preferred = household.preferredLocale;
  const used = household.guests.filter((g) => g.isPlusOne).length;

  return {
    publicId: wedding.publicId,
    householdPublicId: household.publicId,
    householdVersion: household.version,
    householdName: household.name,
    studioConnected: wedding.studioLinks.length > 0,
    wedding: {
      partner1Name: wedding.partner1Name,
      partner2Name: wedding.partner2Name,
      date: fromDbDate(wedding.date),
      city: wedding.city,
      timezone: wedding.timezone,
      locales: wedding.locales,
      defaultLocale: wedding.defaultLocale,
    },
    locale: preferred && wedding.locales.includes(preferred) ? preferred : wedding.defaultLocale,
    answers: open ? 'open' : 'contact_couple',
    deadline,
    respondedAt: household.respondedAt?.toISOString() ?? null,
    plusOnes: {
      allowed: household.plusOnesAllowed,
      remaining: Math.max(
        0,
        Math.min(
          household.plusOnesAllowed - used,
          LIMITS.maxHouseholdSize - household.guests.length,
        ),
      ),
    },
    events: events.map((event) => ({
      ...eventFields(event),
      menu: event.menuOptions.map((option) => {
        const { sortOrder: _order, ...dish } = toMenuOption(option);
        return dish;
      }),
    })),
    guests: household.guests.map((guest) => ({
      id: guest.id,
      firstName: guest.firstName,
      lastName: guest.lastName,
      ageGroup: guest.ageGroup,
      isPlusOne: guest.isPlusOne,
      needsTransfer: guest.needsTransfer,
      needsLodging: guest.needsLodging,
      hasDietary: Boolean(guest.dietaryNote?.text),
      responses: events.map((event) => {
        const response = guest.responses.find((r) => r.eventId === event.id);
        const dish = event.menuOptions.find((o) => o.id === response?.menuOptionId);
        return {
          eventId: event.id,
          status: response?.status ?? 'pending',
          menuOptionId: dish?.id ?? null,
        };
      }),
    })),
    message: household.messages[0]?.text ?? null,
  };
}

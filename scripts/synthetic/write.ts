import { hashPassword } from '@wp/core/password';
import { deriveLinkToken, hashToken, type Keyring } from '@wp/core/tokens';
import { toDbDate } from '@wp/core/time';
import type { Db, Prisma } from '@wp/db';
import { buildHouseholds, inviteToAfterparty, type SyntheticHousehold } from './guests.js';
import { buildHall, buildRules, HALL, seatGuests } from './hall.js';
import { writePlanning } from './planning.js';
import { createRandom } from './random.js';

export const DEMO_PASSWORD = 'demo-wedding-2027';
export const DEMO_USERS = {
  couple: { id: 'syn-u-couple', email: 'couple@example.test', name: 'Олена Коваленко' },
  partner: { id: 'syn-u-partner', email: 'partner@example.test', name: 'Тарас Шевчук' },
  helper: { id: 'syn-u-helper', email: 'helper@example.test', name: 'Ірина Коваленко' },
  organizer: { id: 'syn-u-organizer', email: 'organizer@example.test', name: 'Марта Савицька' },
} as const;

const STUDIO_ID = 'syn-studio';
const DATE = '2027-06-19';
const DEADLINE = '2027-05-20';
const SENT_AT = new Date('2027-03-01T09:00:00Z');
const REPLIED_AT = new Date('2027-03-04T18:30:00Z');

const text = (uk: string, pl: string, en: string) => ({ uk, pl, en });

export interface WeddingSpec {
  id: string;
  partners: [string, string];
  date: string;
  city: string;
  guests: number;
  seed: number;
  /** Events, floor plan, rules and seating as described in the README. */
  full: boolean;
}

const MAIN: WeddingSpec = {
  id: 'syn-w1',
  partners: ['Олена', 'Тарас'],
  date: DATE,
  city: 'Львів',
  guests: 150,
  seed: 1,
  full: true,
};

const STUDIO_WEDDINGS: WeddingSpec[] = [
  {
    id: 'syn-w2',
    partners: ['Kasia', 'Michał'],
    date: '2027-07-10',
    city: 'Kraków',
    guests: 40,
    seed: 2,
    full: false,
  },
  {
    id: 'syn-w3',
    partners: ['Соломія', 'Остап'],
    date: '2027-09-04',
    city: 'Київ',
    guests: 24,
    seed: 3,
    full: false,
  },
];

const PAYMENT_REQUEST = 'syn-payment';

/** Removes the data of a previous run; nothing else is touched. */
export async function removeSynthetic(db: Db): Promise<void> {
  // Payments outlive their wedding, so they are removed on their own.
  await db.payment.deleteMany({ where: { requestId: PAYMENT_REQUEST } });
  await db.wedding.deleteMany({
    where: { id: { in: [MAIN, ...STUDIO_WEDDINGS].map((w) => w.id) } },
  });
  // An active link may not lose its studio, so weddings made in the app are unlinked by hand.
  await db.weddingStudioLink.deleteMany({ where: { studioId: STUDIO_ID } });
  await db.studio.deleteMany({ where: { id: STUDIO_ID } });
  await db.user.deleteMany({
    where: { email: { in: Object.values(DEMO_USERS).map((u) => u.email) } },
  });
}

export async function writeWedding(
  db: Prisma.TransactionClient,
  spec: WeddingSpec,
  keyring: Keyring,
): Promise<SyntheticHousehold[]> {
  const { id: weddingId } = spec;
  const random = createRandom(spec.seed);
  const households = buildHouseholds(random, weddingId, spec.guests);
  if (spec.full) inviteToAfterparty(households, 40);

  await db.wedding.create({
    data: {
      id: weddingId,
      publicId: `${weddingId}-public`,
      finderSlug: `${weddingId}-finder`,
      partner1Name: spec.partners[0],
      partner2Name: spec.partners[1],
      date: toDbDate(spec.date),
      city: spec.city,
      timezone: spec.city === 'Kraków' ? 'Europe/Warsaw' : 'Europe/Kyiv',
      currency: spec.city === 'Kraków' ? 'PLN' : 'UAH',
      locales: spec.city === 'Kraków' ? ['pl', 'en'] : ['uk', 'pl', 'en'],
      defaultLocale: spec.city === 'Kraków' ? 'pl' : 'uk',
      rsvpDeadline: toDbDate(DEADLINE),
      rsvpDeadlineSetAt: SENT_AT,
      onboardedAt: SENT_AT,
    },
  });

  const event = (key: string) => `${weddingId}-${key}`;
  const day = toDbDate(spec.date);
  await db.event.createMany({
    data: [
      {
        id: event('ceremony'),
        weddingId,
        kind: 'ceremony',
        date: day,
        startTime: '14:00',
        endTime: '15:00',
        venueName: 'Ратуша',
        address: `${spec.city}, площа Ринок, 1`,
        sortOrder: 0,
      },
      {
        id: event('banquet'),
        weddingId,
        kind: 'banquet',
        date: day,
        startTime: '16:00',
        endTime: '23:00',
        venueName: 'Садиба «Яблуневий сад»',
        address: `${spec.city}, вулиця Садова, 12`,
        sortOrder: 1,
        dressCode: text('Пастельні відтінки', 'Pastelowe kolory', 'Pastel colours'),
      },
      ...(spec.full
        ? [
            {
              id: event('afterparty'),
              weddingId,
              kind: 'afterparty' as const,
              date: day,
              startTime: '23:30',
              venueName: 'Тераса над рікою',
              sortOrder: 2,
            },
          ]
        : []),
    ],
  });

  const dishes = [
    ['meat', text('Телятина з овочами', 'Cielęcina z warzywami', 'Veal with vegetables'), false],
    [
      'fish',
      text('Судак із лимонним соусом', 'Sandacz w sosie cytrynowym', 'Zander with lemon sauce'),
      false,
    ],
    ['vegan', text('Ризото з грибами', 'Risotto z grzybami', 'Mushroom risotto'), false],
    ['other', text('Дитяче меню', 'Menu dziecięce', 'Children’s menu'), true],
  ] as const;
  await db.menuOption.createMany({
    data: dishes.map(([kind, label, isChildMenu], sortOrder) => ({
      id: `${weddingId}-dish${sortOrder}`,
      weddingId,
      eventId: event('banquet'),
      kind,
      label,
      isChildMenu,
      sortOrder,
    })),
  });

  await db.household.createMany({
    data: households.map((h) => ({
      id: h.id,
      publicId: h.publicId,
      weddingId,
      name: h.name,
      preferredLocale: h.language,
      phoneE164: h.phone,
      email: h.email,
      plusOnesAllowed: h.plusOnesAllowed,
      sentAt: SENT_AT,
      firstOpenedAt: h.responded ? REPLIED_AT : null,
      lastOpenedAt: h.responded ? REPLIED_AT : null,
      respondedAt: h.responded ? REPLIED_AT : null,
    })),
  });
  await db.guest.createMany({
    data: households.flatMap((h) =>
      h.guests.map(({ reply: _reply, ...guest }, position) => ({
        ...guest,
        weddingId,
        householdId: h.id,
        position,
      })),
    ),
  });

  const invitedTo = (h: SyntheticHousehold) =>
    ['ceremony', 'banquet', ...(spec.full && h.afterparty ? ['afterparty'] : [])].map(event);
  await db.householdEventInvite.createMany({
    data: households.flatMap((h) =>
      invitedTo(h).map((eventId) => ({ householdId: h.id, eventId })),
    ),
  });
  await db.eventResponse.createMany({
    data: households.flatMap((h) =>
      h.guests.flatMap((guest, index) =>
        invitedTo(h).map((eventId) => ({
          weddingId,
          eventId,
          guestId: guest.id,
          status: guest.reply,
          menuOptionId:
            eventId === event('banquet') && guest.reply === 'attending'
              ? `${weddingId}-dish${guest.ageGroup === 'child' || guest.ageGroup === 'infant' ? 3 : index % 3}`
              : null,
          respondedAt: guest.reply === 'pending' ? null : REPLIED_AT,
        })),
      ),
    ),
  });

  // The change feed tells the same story as the answers, one family a minute.
  await db.responseRevision.createMany({
    data: households
      .filter((h) => h.responded)
      .map((h, order) => ({
        weddingId,
        householdId: h.id,
        actorType: 'guest' as const,
        createdAt: new Date(REPLIED_AT.getTime() + order * 60_000),
        changes: h.guests.flatMap((guest) =>
          invitedTo(h).map((eventId) => ({
            guestId: guest.id,
            guestName: `${guest.firstName} ${guest.lastName}`.trim(),
            eventId,
            field: 'status',
            from: 'pending',
            to: guest.reply,
          })),
        ),
      })),
  });

  await db.inviteToken.createMany({
    data: households.map((h) => {
      const tokenId = `${h.id}-link`;
      return {
        id: tokenId,
        weddingId,
        householdId: h.id,
        keyVersion: keyring.currentVersion,
        tokenHash: hashToken(deriveLinkToken(keyring, 'invite', tokenId, 1)),
      };
    }),
  });

  const attending = households.flatMap((h) => h.guests.filter((g) => g.reply === 'attending'));
  const notes = [
    'Алергія на горіхи',
    'Без глютену',
    'Непереносимість лактози',
    'Uczulenie na owoce morza',
    'Без свинини',
  ];
  await db.dietaryNote.createMany({
    data: attending
      .filter((_, index) => index % 11 === 3)
      .map((guest, index) => ({
        weddingId,
        guestId: guest.id,
        text: notes[index % notes.length]!,
        consentAt: REPLIED_AT,
        consentVersion: 'synthetic-1',
        consentSource: 'guest' as const,
        consentLocale: 'uk' as const,
      })),
  });
  await db.householdMessage.createMany({
    data: households
      .filter((h) => h.responded)
      .slice(0, 3)
      .map((h) => ({
        weddingId,
        householdId: h.id,
        text: 'Дякуємо за запрошення. Дуже чекаємо на свято.',
      })),
  });

  if (!spec.full) return households;

  await writePlanning(db, weddingId);
  const planId = `${weddingId}-plan`;
  const banquet = event('banquet');
  const elements = buildHall(weddingId);
  await db.floorPlan.create({
    data: { id: planId, weddingId, eventId: banquet, ...HALL, revision: 1, settingsRevision: 1 },
  });
  await db.floorElement.createMany({
    data: elements.map((e, zIndex) => ({ ...e, weddingId, planId, zIndex, revision: 1 })),
  });
  const seats = seatGuests(households, elements, 120);
  await db.seatAssignment.createMany({
    data: seats.map((seat) => ({ ...seat, weddingId, eventId: banquet, revision: 1 })),
  });
  for (const [index, rule] of buildRules(households, seats).entries()) {
    await db.seatingRule.create({
      data: {
        id: `${weddingId}-rule${index + 1}`,
        weddingId,
        eventId: banquet,
        type: rule.type,
        revision: 1,
        members: { create: rule.households.map((householdId) => ({ householdId })) },
      },
    });
  }
  return households;
}

/** Replaces the synthetic data in one transaction and returns the main wedding's households. */
export async function writeSynthetic(db: Db, keyring: Keyring): Promise<SyntheticHousehold[]> {
  await removeSynthetic(db);
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  return db.$transaction(
    async (tx) => {
      await tx.user.createMany({
        data: Object.values(DEMO_USERS).map((user) => ({
          ...user,
          passwordHash,
          emailVerifiedAt: SENT_AT,
        })),
      });

      const households = await writeWedding(tx, MAIN, keyring);
      await tx.weddingMember.createMany({
        data: [
          { weddingId: MAIN.id, userId: DEMO_USERS.couple.id, role: 'couple' },
          { weddingId: MAIN.id, userId: DEMO_USERS.partner.id, role: 'couple' },
          {
            weddingId: MAIN.id,
            userId: DEMO_USERS.helper.id,
            role: 'helper',
            sections: ['guests', 'seating', 'dietary'],
          },
        ],
      });

      // Paid, because 18 tables are far beyond the free plan.
      await tx.payment.create({
        data: {
          weddingId: MAIN.id,
          userId: DEMO_USERS.couple.id,
          planKey: 'couple_full',
          interval: 'once',
          currency: 'UAH',
          amountMinor: 99900,
          status: 'paid',
          provider: 'fake',
          requestId: PAYMENT_REQUEST,
        },
      });

      await tx.studio.create({
        data: {
          id: STUDIO_ID,
          name: 'Студія «Квітень»',
          contactEmail: DEMO_USERS.organizer.email,
          accentColor: '#7a4e5c',
          members: { create: { userId: DEMO_USERS.organizer.id, role: 'owner' } },
          subscriptions: {
            create: {
              planKey: 'studio_pro',
              interval: 'month',
              currency: 'USD',
              status: 'active',
              provider: 'fake',
              providerSubscriptionId: 'syn-subscription',
              currentPeriodEnd: new Date('2028-01-01T00:00:00Z'),
            },
          },
        },
      });
      for (const spec of STUDIO_WEDDINGS) {
        await writeWedding(tx, spec, keyring);
        await tx.weddingStudioLink.create({
          data: {
            weddingId: spec.id,
            studioId: STUDIO_ID,
            linkedByUserId: DEMO_USERS.organizer.id,
          },
        });
      }
      return households;
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
}

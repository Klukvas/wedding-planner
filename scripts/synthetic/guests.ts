import { FIRST_NAMES, LONG_NAMES, SURNAMES, type Language } from './names.js';
import type { Random } from './random.js';

export type Age = 'adult' | 'infant' | 'child' | 'teen';
export type Side = 'partner1' | 'partner2' | 'both';
export type Reply = 'pending' | 'attending' | 'declined';

export interface SyntheticGuest {
  id: string;
  firstName: string;
  lastName: string;
  ageGroup: Age;
  side: Side;
  groupName: string;
  tags: string[];
  isPlusOne: boolean;
  reply: Reply;
}

export interface SyntheticHousehold {
  id: string;
  publicId: string;
  name: string;
  language: Language;
  phone: string | null;
  email: string | null;
  plusOnesAllowed: number;
  afterparty: boolean;
  responded: boolean;
  guests: SyntheticGuest[];
}

const GROUPS: Record<Side, readonly string[]> = {
  partner1: ['Родина нареченої', 'Університет', 'Робота'],
  partner2: ['Родина нареченого', 'Друзі з Польщі', 'Спорт'],
  both: ['Спільні друзі'],
};
const TAGS = ['близькі', 'колеги', 'з дороги', 'фотозона', 'перший танець'] as const;
// A repeating mix of 1–6 people per household.
const SIZES = [2, 4, 1, 3, 2, 5, 2, 1, 6, 2, 3, 2, 4, 1, 2];

const pad = (value: number) => String(value).padStart(3, '0');

export function buildHouseholds(
  random: Random,
  prefix: string,
  totalGuests: number,
): SyntheticHousehold[] {
  const households: SyntheticHousehold[] = [];
  let guestNumber = 0;
  for (let index = 0; guestNumber < totalGuests; index += 1) {
    const size = Math.min(SIZES[index % SIZES.length]!, totalGuests - guestNumber);
    const long = index % 11 === 4 ? LONG_NAMES[Math.floor(index / 11) % LONG_NAMES.length] : null;
    const language: Language = long?.language ?? (random.chance(0.25) ? 'pl' : 'uk');
    const surname = random.pick(SURNAMES[language]);
    const side: Side = random.pick(['partner1', 'partner1', 'partner2', 'partner2', 'both']);
    const groupName = random.pick(GROUPS[side]);
    const responded = random.chance(0.78);
    const declines = responded && random.chance(0.1);
    const plusOne = size === 2 && random.chance(0.2);

    const guests: SyntheticGuest[] = [];
    for (let member = 0; member < size; member += 1) {
      guestNumber += 1;
      const female = member === 1 || (member !== 0 && random.chance(0.5));
      const isChild = member >= 2;
      const isPlusOne = plusOne && member === 1;
      const tags = TAGS.filter(() => random.chance(0.08));
      guests.push({
        id: `${prefix}-g${pad(guestNumber)}`,
        firstName:
          member === 0 && long
            ? long.first
            : random.pick(FIRST_NAMES[language][female ? 'female' : 'male']),
        lastName: member === 0 && long ? long.last : surname[female ? 1 : 0],
        ageGroup: isChild ? random.pick<Age>(['child', 'child', 'teen', 'infant']) : 'adult',
        side,
        groupName,
        tags,
        isPlusOne,
        reply: !responded
          ? 'pending'
          : declines || (member > 0 && random.chance(0.03))
            ? 'declined'
            : 'attending',
      });
    }

    const first = guests[0]!;
    households.push({
      id: `${prefix}-h${pad(index + 1)}`,
      publicId: `${prefix}-hp${pad(index + 1)}`,
      name:
        size === 1
          ? `${first.firstName} ${first.lastName}`
          : `${language === 'uk' ? 'Родина' : 'Rodzina'}: ${first.lastName}`,
      language,
      // Numbers from ranges that are never assigned to subscribers.
      phone: random.chance(0.85)
        ? `${language === 'uk' ? '+38000' : '+48000'}${String(1_000_000 + index).slice(-7)}`
        : null,
      email: random.chance(0.4) ? `${prefix}.h${pad(index + 1)}@example.test` : null,
      plusOnesAllowed: plusOne ? 1 : 0,
      afterparty: false,
      responded,
      guests,
    });
  }
  return households;
}

/** Marks households so that exactly `count` guests are invited to the afterparty. */
export function inviteToAfterparty(households: SyntheticHousehold[], count: number): void {
  let left = count;
  // Households without children first, then whatever still fits.
  const byPreference = [...households].sort(
    (a, b) =>
      Number(a.guests.some((g) => g.ageGroup !== 'adult')) -
      Number(b.guests.some((g) => g.ageGroup !== 'adult')),
  );
  for (const household of byPreference) {
    if (household.guests.length <= left) {
      household.afterparty = true;
      left -= household.guests.length;
    }
  }
  if (left !== 0) throw new Error(`Cannot invite exactly ${count} guests`);
}

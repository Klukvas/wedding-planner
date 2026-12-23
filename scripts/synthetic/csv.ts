import type { SyntheticHousehold } from './guests.js';

const HEADER = [
  'Сім’я',
  'Ім’я',
  'Прізвище',
  'Вік',
  'Сторона',
  'Група',
  'Теги',
  'Телефон',
  'E-mail',
];
const AGE = { adult: 'дорослий', teen: 'підліток', child: 'дитина', infant: 'немовля' };
const SIDE = { partner1: 'наречена', partner2: 'наречений', both: 'обоє' };

const cell = (value: string) =>
  /[",;\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/** With a byte order mark, so spreadsheet programs open Cyrillic and Polish letters correctly. */
export function guestsCsv(households: SyntheticHousehold[]): string {
  const rows = households.flatMap((household) =>
    household.guests.map((guest, index) => [
      household.name,
      guest.firstName,
      guest.lastName,
      AGE[guest.ageGroup],
      SIDE[guest.side],
      guest.groupName,
      guest.tags.join(', '),
      index === 0 ? (household.phone ?? '') : '',
      index === 0 ? (household.email ?? '') : '',
    ]),
  );
  return `\uFEFF${[HEADER, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

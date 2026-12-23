const POLISH: Record<string, string> = {
  ą: 'a',
  ć: 'c',
  ę: 'e',
  ł: 'l',
  ń: 'n',
  ó: 'o',
  ś: 's',
  ź: 'z',
  ż: 'z',
};

/**
 * Comparison form for search and duplicates: case, apostrophe variants and Polish diacritics do
 * not matter. Cyrillic letters such as й and ї stay distinct.
 */
export function foldText(value: string): string {
  return value
    .normalize('NFC')
    .toLocaleLowerCase('uk')
    .replace(/[’ʼ`´‘]/g, "'")
    .replace(/[ąćęłńóśźż]/g, (letter) => POLISH[letter]!)
    .replace(/\s+/g, ' ')
    .trim();
}

/** The same for "Іван Петренко" and "Петренко Іван". */
export const nameKey = (firstName: string, lastName: string): string =>
  foldText(`${firstName} ${lastName}`).split(' ').sort().join(' ');

export function splitFullName(value: string): { firstName: string; lastName: string } {
  const [firstName = '', ...rest] = value.trim().split(/\s+/);
  return { firstName, lastName: rest.join(' ') };
}

/** Used when a household was not given a name of its own. */
export function defaultHouseholdName(guests: { firstName: string; lastName?: string }[]): string {
  const [first] = guests;
  if (!first) return '';
  const full = `${first.firstName} ${first.lastName ?? ''}`.trim();
  if (guests.length === 1) return full.slice(0, 80);
  return guests
    .map((guest) => guest.firstName)
    .join(', ')
    .slice(0, 80);
}

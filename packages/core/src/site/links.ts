/** Gift details are only displayed; money never passes through the service. */

export const MONOBANK_HOST = 'send.monobank.ua';

/** A Monobank jar link, rebuilt from its parts so nothing odd survives; null when it is not one. */
export function monoJarUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== MONOBANK_HOST) return null;
  if (url.port || url.username || url.password) return null;
  if (!/^\/(jar\/)?[A-Za-z0-9_-]{4,64}\/?$/.test(url.pathname)) return null;
  return `https://${MONOBANK_HOST}${url.pathname}`;
}

/** IBAN without spaces when its check digits are right. */
export function normalizeIban(input: string): string | null {
  const iban = input.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return null;
  const digits = `${iban.slice(4)}${iban.slice(0, 4)}`.replace(/[A-Z]/g, (c) =>
    String(c.charCodeAt(0) - 55),
  );
  let remainder = 0;
  for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1 ? iban : null;
}

/** "UA21 3223 1300 …": four characters at a time, as banks print it. */
export const formatIban = (iban: string): string => iban.replace(/(.{4})(?=.)/g, '$1 ');

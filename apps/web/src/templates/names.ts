/** From here on a name takes several lines, and the design size would push the card apart. */
const LONG_NAME = 24;
const SHRINK = 0.6;

export const hasLongName = (partners: readonly string[]) =>
  partners.some((name) => name.length > LONG_NAME);

/**
 * The design size of the names on a card: smaller for very long ones, and on a short window so
 * a card filling half a desktop screen is not cut off.
 */
export function idealSize(partners: readonly string[], cqi: number, rem: number): string {
  const k = hasLongName(partners) ? SHRINK : 1;
  return `min(${cqi * k}cqi, ${rem * k}rem, calc(var(--screen-h, 100svh) * ${0.13 * k}))`;
}

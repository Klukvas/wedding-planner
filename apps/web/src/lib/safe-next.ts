/** A return address is followed only into our own cabinets, never to another origin. */
export function safeNext(value: string | string[] | undefined | null): string | null {
  if (typeof value !== 'string') return null;
  if (!/^\/(app|studio)(?![^/?#])/.test(value) || value.includes('\\')) return null;
  return value;
}

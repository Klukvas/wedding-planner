/** Where a person was when a limit stopped them; the billing page leads back there. */
export const LOCKED_SECTIONS = ['seating', 'print', 'budget', 'timeline', 'invitation'] as const;
export type LockedSection = (typeof LOCKED_SECTIONS)[number];

export const lockedSection = (value: unknown): LockedSection | null =>
  LOCKED_SECTIONS.find((section) => section === value) ?? null;

// The provider's page is another site, so the way back has to outlive the navigation.
const key = (weddingId: string) => `wp_upgrade_from:${weddingId}`;

export function rememberOrigin(weddingId: string, from: LockedSection | null): void {
  try {
    if (from) sessionStorage.setItem(key(weddingId), from);
    else sessionStorage.removeItem(key(weddingId));
  } catch {
    // Storage switched off: only the way back is lost.
  }
}

export function recallOrigin(weddingId: string): LockedSection | null {
  try {
    return lockedSection(sessionStorage.getItem(key(weddingId)));
  } catch {
    return null;
  }
}

/** Where a person was when a limit stopped them; the billing page leads back there. */
export const LOCKED_SECTIONS = ['seating', 'print', 'budget', 'timeline', 'invitation'] as const;
export type LockedSection = (typeof LOCKED_SECTIONS)[number];

export const lockedSection = (value: unknown): LockedSection | null =>
  LOCKED_SECTIONS.find((section) => section === value) ?? null;

export const STUDIO_SECTIONS = ['weddings', 'halls', 'brand', 'team'] as const;
export type StudioSection = (typeof STUDIO_SECTIONS)[number];

export const studioSection = (value: unknown): StudioSection | null =>
  STUDIO_SECTIONS.find((section) => section === value) ?? null;

// The provider's page is another site, so the way back has to outlive the navigation.
/** `owner` is the wedding or the studio that pays. */
const key = (owner: string) => `wp_upgrade_from:${owner}`;

export function rememberOrigin(owner: string, from: LockedSection | StudioSection | null): void {
  try {
    if (from) sessionStorage.setItem(key(owner), from);
    else sessionStorage.removeItem(key(owner));
  } catch {
    // Storage switched off: only the way back is lost.
  }
}

export function recallOrigin(owner: string): string | null {
  try {
    return sessionStorage.getItem(key(owner));
  } catch {
    return null;
  }
}

/**
 * Names of the dietary consent texts. A stored note keeps the name of the text that was on the
 * screen; the texts themselves live in the message files (docs/plan/consent-versions.md).
 */

/** Stored when a page that predates named texts sends a note. Never accepted from a form. */
export const LEGACY_DIETARY_CONSENT_VERSION = '1';

export const GUEST_DIETARY_CONSENT = {
  /** No studio takes part in the wedding. */
  independent: 'guest-2',
  /** A studio team takes part and sees the note. */
  studio: 'guest-studio-2',
} as const;

export const COUPLE_DIETARY_CONSENT = 'couple-2';

/**
 * What the API accepts from each form. A replaced text stays on its list for one release, so a
 * page opened before the release can still save.
 */
export const DIETARY_CONSENT_VERSIONS: Record<'guest' | 'couple', readonly string[]> = {
  guest: [GUEST_DIETARY_CONSENT.independent, GUEST_DIETARY_CONSENT.studio],
  couple: [COUPLE_DIETARY_CONSENT],
};

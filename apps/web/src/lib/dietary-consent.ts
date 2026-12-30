import type { Locale } from '@wp/config/locales';
import type { DietaryInput } from '@wp/core/contracts/guests';
import { COUPLE_DIETARY_CONSENT, GUEST_DIETARY_CONSENT } from '@wp/core/guests/consent-versions';

/** A consent text as it was on the screen: which one, and in which language. */
export interface DietaryConsent {
  version: string;
  locale: Locale;
}

/** The text a guest sees, and the message that holds it. */
export function guestConsent(studioConnected: boolean | undefined, locale: Locale) {
  // A view that does not say cannot rule a studio out; the text naming one is never untrue.
  const studio = studioConnected !== false;
  return {
    note: studio ? ('noteStudio' as const) : ('noteIndependent' as const),
    shown: {
      version: studio ? GUEST_DIETARY_CONSENT.studio : GUEST_DIETARY_CONSENT.independent,
      locale,
    },
  };
}

/** A tick counts only while the very text it was given to is on the screen. */
export const isAccepted = (
  accepted: DietaryConsent | null,
  shown: DietaryConsent,
): accepted is DietaryConsent =>
  accepted !== null && accepted.version === shown.version && accepted.locale === shown.locale;

/** Body of PUT dietary from the couple's form, in the language of the screen. */
export const coupleDietaryBody = (
  text: string,
  attested: boolean,
  locale: Locale,
): DietaryInput => ({
  text,
  consentAttested: attested,
  consent: { version: COUPLE_DIETARY_CONSENT, locale },
});

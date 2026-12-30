import type { Locale } from './locales.js';

export type LegalDocuments = Record<
  Locale,
  {
    termsVersion: string;
    termsUrl: string;
    privacyVersion: string;
    privacyUrl: string;
  }
>;

// For each document, a (locale, version) pair must always identify one text at one unchanged URL.
export const LEGAL_DOCUMENTS: LegalDocuments | null = null;

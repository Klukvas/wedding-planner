import type { LegalDocuments } from '@wp/config/legal';
import { z } from 'zod';
import { cleanText, httpsUrlSchema, localeSchema } from './common.js';

const documentVersion = z
  .string()
  .refine((value) => value.trim() !== '' && cleanText(value) === value);
// Check the original spelling too: URL parsing can discard empty credentials or a bare '?'.
const documentUrl = z
  .string()
  .regex(/^https:\/\/[^\s/?#@\\]+(?:[/#][^\s?\\]*)?$/i)
  .pipe(httpsUrlSchema);

export const legalDocumentsSchema = z.record(
  localeSchema,
  z.strictObject({
    termsVersion: documentVersion,
    termsUrl: documentUrl,
    privacyVersion: documentVersion,
    privacyUrl: documentUrl,
  }),
) satisfies z.ZodType<LegalDocuments>;

export const legalDocumentsDtoSchema = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({ enabled: z.literal(true), documents: legalDocumentsSchema }),
]);
export type LegalDocumentsDto = z.infer<typeof legalDocumentsDtoSchema>;

export const acceptanceSchema = z.strictObject({
  locale: localeSchema,
  termsVersion: documentVersion,
  privacyVersion: documentVersion,
});
export type Acceptance = z.infer<typeof acceptanceSchema>;

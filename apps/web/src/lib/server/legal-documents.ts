import 'server-only';
import type { Locale } from '@wp/config/locales';
import {
  legalDocumentsDtoSchema,
  type LegalDocumentsDto,
} from '@wp/core/contracts/legal-documents';
import { cache } from 'react';
import { readReply } from '../api/error';
import { apiRequest } from './api';

// Only an explicit "off" lets registration proceed without the documents.
export const legalDocuments = cache(async (): Promise<LegalDocumentsDto | null> => {
  try {
    const response = await apiRequest('/auth/documents', { signal: AbortSignal.timeout(5000) });
    return legalDocumentsDtoSchema.parse(await readReply(response));
  } catch {
    return null;
  }
});

export async function privacyPolicyUrl(locale: Locale): Promise<string | undefined> {
  const reply = await legalDocuments();
  return reply?.enabled ? reply.documents[locale].privacyUrl : undefined;
}

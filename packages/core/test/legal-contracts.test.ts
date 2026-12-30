import { describe, expect, it } from 'vitest';
import { registerSchema } from '../src/contracts/auth.js';
import { acceptanceSchema, legalDocumentsDtoSchema } from '../src/contracts/legal-documents.js';

const pair = {
  termsVersion: 'terms-test',
  termsUrl: 'https://documents.test/terms',
  privacyVersion: 'privacy-test',
  privacyUrl: 'https://documents.test/privacy',
};
const documents = { uk: pair, pl: pair, en: pair };

describe('public registration documents', () => {
  it('distinguishes an explicit off switch from an unknown or incomplete response', () => {
    const off = { enabled: false };
    const on = { enabled: true, documents };
    expect(legalDocumentsDtoSchema.parse(off)).toEqual(off);
    expect(legalDocumentsDtoSchema.parse(on)).toEqual(on);
    for (const invalid of [
      null,
      {},
      { ...off, documents },
      { enabled: true },
      { enabled: true, documents: { uk: pair } },
      { enabled: true, documents: { ...documents, uk: { ...pair, extra: true } } },
    ]) {
      expect(legalDocumentsDtoSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it.each([
    'relative',
    'https:documents.test',
    'https://',
    'https://documents.test/?',
    'https://@documents.test/',
    'https://user:pass@documents.test/',
    'https://documents.test:99999/',
  ])('rejects the document address %s', (termsUrl) => {
    const response = { enabled: true, documents: { ...documents, en: { ...pair, termsUrl } } };
    expect(legalDocumentsDtoSchema.safeParse(response).success).toBe(false);
  });

  it('defers acceptance validation until the switch is known', () => {
    const input = {
      email: 'account@example.test',
      name: 'Test',
      password: 'correct-horse-battery',
      locale: 'pl',
      acceptance: ['old'],
    };
    expect(registerSchema.parse(input)).toEqual(input);
    expect(acceptanceSchema.safeParse(input.acceptance).success).toBe(false);
    const acceptance = { locale: 'pl', termsVersion: 'terms-test', privacyVersion: 'privacy-test' };
    expect(acceptanceSchema.parse(acceptance)).toEqual(acceptance);
    expect(acceptanceSchema.safeParse({ ...acceptance, acceptedAt: 0 }).success).toBe(false);
  });
});

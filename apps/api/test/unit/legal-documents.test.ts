import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/env.js';

const enabled = { FEATURE_LEGAL_DOCUMENTS: 'on' };
const pair = {
  termsVersion: 'terms-test',
  termsUrl: 'https://documents.test/terms',
  privacyVersion: 'privacy-test',
  privacyUrl: 'https://documents.test/privacy',
};
const documents = { uk: pair, en: pair, pl: pair };

describe('registration document configuration', () => {
  it('does not publish documents by default, even when available', () => {
    expect(loadConfig({}, documents).legalDocuments).toBeNull();
    expect(loadConfig({ FEATURE_LEGAL_DOCUMENTS: 'off' }, {}).legalDocuments).toBeNull();
  });

  it('requires documents at startup when enabled', () => {
    expect(() => loadConfig(enabled, null)).toThrow(ConfigError);
    expect(() => loadConfig(enabled, null)).toThrow(/FEATURE_LEGAL_DOCUMENTS.*config\/legal.ts/);
    expect(loadConfig(enabled, documents).legalDocuments).toEqual(documents);
  });

  it.each([
    { uk: pair, en: pair },
    { ...documents, de: pair },
    { ...documents, uk: { ...pair, termsVersion: '  ' } },
    { ...documents, pl: { ...pair, privacyVersion: '' } },
    { ...documents, en: { ...pair, termsUrl: 'http://documents.test/terms' } },
    { ...documents, uk: { ...pair, privacyUrl: 'https://documents.test/privacy?lang=uk' } },
    { ...documents, pl: { ...pair, termsUrl: 'https://private-marker@documents.test/' } },
  ])('refuses invalid documents at startup without echoing values (%#)', (invalid) => {
    expect(() => loadConfig(enabled, invalid)).toThrow(/FEATURE_LEGAL_DOCUMENTS/);
    expect(() => loadConfig(enabled, invalid)).not.toThrow(/private-marker/);
  });
});

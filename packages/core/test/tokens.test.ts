import { describe, expect, it } from 'vitest';
import {
  deriveLinkToken,
  hashToken,
  LINK_TOKEN_PATTERN,
  parseKeyring,
  randomPublicId,
  signRecordLink,
  verifyRecordLink,
} from '../src/tokens.js';

const ring = parseKeyring('first-secret');

describe('link tokens', () => {
  it('is 22 base62 characters and can be derived again', () => {
    const token = deriveLinkToken(ring, 'invite', 'abc', 1);
    expect(token).toMatch(LINK_TOKEN_PATTERN);
    expect(deriveLinkToken(ring, 'invite', 'abc', 1)).toBe(token);
  });

  it('differs by id, generation, domain and secret', () => {
    const token = deriveLinkToken(ring, 'invite', 'abc', 1);
    expect(deriveLinkToken(ring, 'invite', 'abd', 1)).not.toBe(token);
    expect(deriveLinkToken(ring, 'invite', 'abc', 2)).not.toBe(token);
    expect(deriveLinkToken(ring, 'timeline', 'abc', 1)).not.toBe(token);
    expect(deriveLinkToken(parseKeyring('other'), 'invite', 'abc', 1)).not.toBe(token);
  });

  it('keeps old key versions readable after rotation', () => {
    const rotated = parseKeyring('2:second-secret,1:first-secret');
    expect(rotated.currentVersion).toBe(2);
    expect(deriveLinkToken(rotated, 'invite', 'abc', 1, 1)).toBe(
      deriveLinkToken(ring, 'invite', 'abc', 1),
    );
    const old = signRecordLink(ring, 'unsubscribe', 'h1');
    expect(verifyRecordLink(rotated, 'unsubscribe', old)).toBe('h1');
  });

  it('rejects tampered record links and other domains', () => {
    const link = signRecordLink(ring, 'consent', 'note-1');
    expect(verifyRecordLink(ring, 'consent', link)).toBe('note-1');
    expect(verifyRecordLink(ring, 'unsubscribe', link)).toBeNull();
    expect(verifyRecordLink(ring, 'consent', link.replace('note-1', 'note-2'))).toBeNull();
    expect(verifyRecordLink(ring, 'consent', '9.note-1.' + 'a'.repeat(22))).toBeNull();
  });

  it('refuses an ambiguous key list', () => {
    expect(() => parseKeyring('one,two')).toThrow();
    expect(() => parseKeyring('')).toThrow();
  });

  it('hashes and generates identifiers', () => {
    expect(hashToken('a')).toHaveLength(64);
    const ids = new Set(Array.from({ length: 200 }, () => randomPublicId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[0-9A-Za-z]{16}$/);
  });
});

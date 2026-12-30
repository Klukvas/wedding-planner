import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES, type Locale } from '@wp/config/locales';
import { repoRoot } from '@wp/config/paths';
import {
  COUPLE_DIETARY_CONSENT,
  DIETARY_CONSENT_VERSIONS,
  GUEST_DIETARY_CONSENT,
  LEGACY_DIETARY_CONSENT_VERSION,
} from '@wp/core/guests/consent-versions';
import { describe, expect, it } from 'vitest';

// A published text never changes under its name: new wording needs a new name.
// Each name keeps its hashes, even after it leaves the server's list.
const hashes: Record<string, Record<Locale, string>> = {
  'guest-2': {
    uk: '6ce6f7bb1d5050053cc093e503e28b489795c199da01b551bde7d3df73b8ccb5',
    pl: 'bd2f1cde1373648bc1ee601c545856935d9666da1989fd87494b4eca8eee65f9',
    en: '2a5923ebad266ba552d3e88c92231ef87fd4a0446dbeb1e1f06fdc46eb741ceb',
  },
  'guest-studio-2': {
    uk: '919e50030182742a951a02a109e5ef8af5d61327a7063182f11aeeff03062ff6',
    pl: '93102eb854061bd981397e7a29798abf18768a1a35df811627cf300e842925d7',
    en: '05cd75e5173926575410ad929293a6bd0651266425532e535fd3baa0d3b80edd',
  },
  'couple-2': {
    uk: 'af5569ce664f4336aebfdf840c02e584456f104a9981d0b5fd7c81558ce3e26b',
    pl: '4b6e475d69119ab1831e98e15454805b6488876d56cbb21e1f283e5771517e8d',
    en: 'bb06eb6e15084629a2a4b8704008de6bbc67cc1227a45caa3d455204fe27cf5c',
  },
};

function messages(locale: Locale, name: string) {
  return JSON.parse(readFileSync(join(repoRoot(), 'messages', locale, name + '.json'), 'utf8'));
}

function digest(fields: string[]) {
  for (const field of fields) expect(field).toBeTruthy();
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

describe('dietary consent texts', () => {
  it('accepts only named texts, each from one form', () => {
    const accepted = Object.values(DIETARY_CONSENT_VERSIONS).flat();
    expect(new Set(accepted).size).toBe(accepted.length);
    expect(accepted).not.toContain(LEGACY_DIETARY_CONSENT_VERSION);
    for (const version of accepted) expect(Object.keys(hashes)).toContain(version);
  });

  it.each(LOCALES)('%s holds the published wording of every name', (locale) => {
    const { dietary } = messages(locale, 'rsvp');
    const { form } = messages(locale, 'guests');
    const guest = {
      Independent: GUEST_DIETARY_CONSENT.independent,
      Studio: GUEST_DIETARY_CONSENT.studio,
    };
    for (const [variant, version] of Object.entries(guest)) {
      const text = digest([
        'guest',
        locale,
        variant,
        dietary.title,
        dietary.consent,
        dietary['note' + variant],
        dietary.notSaved,
      ]);
      expect(text, version).toBe(hashes[version]![locale]);
    }
    const couple = digest(['couple', locale, form.dietary, form.dietaryHint, form.attest]);
    expect(couple, COUPLE_DIETARY_CONSENT).toBe(hashes[COUPLE_DIETARY_CONSENT]![locale]);
  });
});

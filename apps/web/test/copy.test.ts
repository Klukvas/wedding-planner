import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const messages = (locale: string, name: string): string[] => {
  const walk = (value: unknown): string[] =>
    typeof value === 'string' ? [value] : Object.values(value as object).flatMap(walk);
  return walk(
    JSON.parse(
      readFileSync(new URL(`../../../messages/${locale}/${name}.json`, import.meta.url), 'utf8'),
    ),
  );
};

describe('Polish copy', () => {
  it('speaks to the studio as one person', () => {
    const plural = /(?<!\p{L})(wy|was|wam|wasz\p{L}*)(?!\p{L})/iu;
    expect(messages('pl', 'studio').filter((text) => plural.test(text))).toEqual([]);
  });

  it('calls the event "wesele" in the cabinets', () => {
    for (const name of ['billing', 'privacy', 'settings', 'studio', 'overview', 'access']) {
      expect(messages('pl', name).filter((text) => /(?<!\p{L})ślub(?!\p{L}*ny)/iu.test(text)))
        // Congratulations belong to the ceremony.
        .toEqual(name === 'overview' ? [expect.stringContaining('Gratulacje')] : []);
    }
  });
});

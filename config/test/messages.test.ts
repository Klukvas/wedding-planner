import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../../packages/core/src/errors.js';
import { LOCALES } from '../locales.js';

const root = fileURLToPath(new URL('../../messages/', import.meta.url));
const read = (locale: string, file: string): unknown =>
  JSON.parse(readFileSync(join(root, locale, file), 'utf8'));

function leaves(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();
const files = readdirSync(join(root, 'uk')).sort();

describe('message dictionaries', () => {
  it('have the same namespaces in every locale', () => {
    for (const locale of LOCALES) expect(readdirSync(join(root, locale)).sort()).toEqual(files);
  });

  it.each(files)('%s has the same keys and placeholders, and no empty strings', (file) => {
    const reference = leaves(read('uk', file));
    for (const locale of LOCALES) {
      const entries = new Map(leaves(read(locale, file)));
      expect([...entries.keys()].sort()).toEqual(reference.map(([key]) => key).sort());
      for (const [key, text] of reference) {
        expect(entries.get(key)?.trim(), `${locale} ${key}`).toBeTruthy();
        expect(placeholders(entries.get(key)!), `${locale} ${key}`).toEqual(placeholders(text));
      }
    }
  });

  it('translate every API error code', () => {
    const errors = read('en', 'errors.json') as Record<string, string>;
    expect(ERROR_CODES.filter((code) => !errors[code])).toEqual([]);
  });
});

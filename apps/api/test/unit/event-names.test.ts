import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from '@wp/config/locales';
import { repoRoot } from '@wp/config/paths';
import { describe, expect, it } from 'vitest';
import { mailStrings } from '../../src/mail/messages.js';
import { printStrings } from '../../src/print/strings.js';

const read = (locale: string, name: string) =>
  JSON.parse(readFileSync(join(repoRoot(), 'messages', locale, `${name}.json`), 'utf8'));

describe('event names', () => {
  it.each(LOCALES)('%s: one set of names everywhere', (locale) => {
    const names = read(locale, 'events').kind;
    expect(mailStrings(locale).export.eventKinds).toEqual(names);
    expect(printStrings(locale).eventKinds).toEqual(names);
    // The guest page has its own namespace; it must not drift either.
    expect(read(locale, 'invitation').events).toMatchObject(names);
    expect(read(locale, 'seating').eventKinds).toBeUndefined();
  });
});

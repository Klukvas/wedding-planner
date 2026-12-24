import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locale } from '@wp/config/locales';
import { repoRoot } from '@wp/config/paths';

export type EventNames = Record<
  'ceremony' | 'banquet' | 'afterparty' | 'second_day' | 'other',
  string
>;

/** The names the couple and their guests see, so mail, files and print cannot drift apart. */
export function eventNames(locale: Locale): EventNames {
  const path = join(repoRoot(), 'messages', locale, 'events.json');
  return (JSON.parse(readFileSync(path, 'utf8')) as { kind: EventNames }).kind;
}

import { SECTION_KEYS, type SectionSetting } from '../contracts/site.js';

/** The couple's order first, then anything it does not mention, switched on. */
export function normalizeSections(stored: readonly SectionSetting[] = []): SectionSetting[] {
  const seen = new Set<string>();
  const known = stored.filter(({ key }) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return (SECTION_KEYS as readonly string[]).includes(key);
  });
  return [
    ...known,
    ...SECTION_KEYS.filter((key) => !seen.has(key)).map((key) => ({ key, enabled: true })),
  ];
}

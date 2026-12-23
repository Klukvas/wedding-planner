import type { Locale } from '@wp/config/locales';
import type { LocalizedText } from '@wp/core/contracts/events';

/** The text in the reader's language, otherwise whichever the couple did fill in. */
export const localized = (
  text: LocalizedText | null | undefined,
  locale: Locale,
  fallback: Locale = 'uk',
): string => text?.[locale] || text?.[fallback] || text?.uk || text?.en || text?.pl || '';

/** A custom title wins over the name of the kind. `kindName` comes from events.kind. */
export function eventName<K extends string>(
  event: { kind: K; title: LocalizedText | null },
  locale: Locale,
  kindName: (kind: K) => string,
): string {
  // A title written for one language would read as a mistake in another, so only the reader's
  // own replaces the translated kind; "other" has no kind worth showing.
  const own = event.title?.[locale];
  if (own) return own;
  if (event.kind === 'other') return localized(event.title, locale) || kindName(event.kind);
  return kindName(event.kind);
}

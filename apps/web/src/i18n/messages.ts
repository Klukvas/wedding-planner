import type { Locale } from '@wp/config/locales';

/** One file per namespace and locale in messages/. A test keeps this list complete. */
export const NAMESPACES = [
  'access',
  'ai',
  'auth',
  'billing',
  'budget',
  'common',
  'errors',
  'events',
  'feed',
  'finder',
  'guest',
  'guests',
  'invitation',
  'landing',
  'mail',
  'nav',
  'overview',
  'print',
  'privacy',
  'rsvp',
  'seating',
  'send',
  'settings',
  'site',
  'studio',
  'timeline',
  'wedding',
] as const;

export async function loadMessages(locale: Locale): Promise<Record<string, unknown>> {
  const entries = await Promise.all(
    NAMESPACES.map(async (namespace) => {
      const file = (await import(`../../../../messages/${locale}/${namespace}.json`)) as {
        default: Record<string, unknown>;
      };
      return [namespace, file.default] as const;
    }),
  );
  return Object.fromEntries(entries);
}

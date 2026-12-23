import type { Locale } from '@wp/config/locales';

const NAMES: Record<Locale, string> = { uk: 'Українська', pl: 'Polski', en: 'English' };

/** The language travels in the address, so nothing has to be stored on the guest's phone. */
export function LanguageLinks({
  locales,
  current,
  label,
}: {
  locales: Locale[];
  current: Locale;
  label: string;
}) {
  if (locales.length < 2) return null;
  return (
    <nav aria-label={label}>
      <ul className="flex gap-1">
        {locales.map((locale) => (
          <li key={locale}>
            <a
              href={`?lang=${locale}`}
              hrefLang={locale}
              lang={locale}
              aria-label={`${locale.toUpperCase()}, ${NAMES[locale]}`}
              aria-current={locale === current ? 'true' : undefined}
              className="flex size-11 items-center justify-center rounded-m text-small text-text-muted uppercase aria-[current=true]:bg-surface-sunken aria-[current=true]:font-medium aria-[current=true]:text-text"
            >
              {locale}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

'use client';

import { LOCALES, type Locale } from '@wp/config/locales';
import { cx } from '@/components/ui/cx';
import { setLocaleCookie } from '@/lib/locale-cookie';
import { LOCALE_NAMES } from '@/lib/locales';

/**
 * Real links, so that they work without script and search engines follow them. A click also
 * records the choice, which the sign-in pages then keep.
 */
export function LanguageLinks({
  current,
  path,
  label,
  stacked = false,
}: {
  current: Locale;
  /** The page without its language prefix. */
  path: string;
  label: string;
  stacked?: boolean;
}) {
  return (
    <ul aria-label={label} className={cx('flex', stacked && 'flex-col')}>
      {LOCALES.map((locale) => (
        <li key={locale}>
          <a
            href={`/${locale}${path}`}
            hrefLang={locale}
            lang={locale}
            aria-current={locale === current ? 'true' : undefined}
            onClick={() => setLocaleCookie(locale)}
            className={cx(
              'group flex h-11 min-w-11 items-center rounded-m px-2 text-small text-text-muted hover:text-text aria-[current]:text-text',
              stacked ? 'justify-start' : 'justify-center',
            )}
          >
            <span className="border-b border-transparent py-0.5 group-aria-[current]:border-text">
              {stacked ? LOCALE_NAMES[locale].name : LOCALE_NAMES[locale].short}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

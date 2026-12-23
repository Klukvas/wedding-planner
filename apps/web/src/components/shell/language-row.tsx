'use client';

import { LOCALES } from '@wp/config/locales';
import { useLocale, useTranslations } from 'next-intl';
import { cx } from '@/components/ui/cx';
import { setLocaleCookie } from '@/lib/locale-cookie';
import { LOCALE_NAMES } from '@/lib/locales';
import { useHydrated } from '@/components/ui/use-media-query';
import { useSwitchLocale } from './use-switch-locale';

/** The "Укр Pl En" row of public pages. */
export function LanguageRow({
  className,
  localizedPath = false,
}: {
  className?: string;
  /** The page lives under /{locale}: go to the other address instead of re-rendering. */
  localizedPath?: boolean;
}) {
  const t = useTranslations('common');
  const current = useLocale();
  const hydrated = useHydrated();
  const { change, pending } = useSwitchLocale(false);
  return (
    <div role="group" aria-label={t('language')} className={cx('flex', className)}>
      {LOCALES.map((locale) => (
        <button
          key={locale}
          type="button"
          lang={locale}
          aria-pressed={locale === current}
          // Starts with the visible text, so that voice control finds the button by it.
          aria-label={`${LOCALE_NAMES[locale].short}, ${LOCALE_NAMES[locale].name}`}
          disabled={!hydrated || pending}
          onClick={() => {
            if (!localizedPath) return change(locale);
            setLocaleCookie(locale);
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- The root layout (lang, dictionaries) only renders anew on a full load.
            window.location.assign(`/${locale}`);
          }}
          className="group flex h-11 min-w-11 items-center justify-center rounded-m px-1 text-small text-text-muted hover:text-text aria-pressed:text-text"
        >
          <span className="border-b border-transparent py-0.5 group-aria-pressed:border-text">
            {LOCALE_NAMES[locale].short}
          </span>
        </button>
      ))}
    </div>
  );
}

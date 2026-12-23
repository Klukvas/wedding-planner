'use client';

import type { Locale } from '@wp/config/locales';
import { useRouter } from 'next/navigation';
import { useTransition, type MouseEvent } from 'react';
import { setLocaleCookie } from '@/lib/locale-cookie';
import { LOCALE_NAMES } from '@/lib/locales';
import css from './language-switch.module.css';

/**
 * Links work without script; with it the page is re-rendered in place, so a half-filled reply
 * form keeps what was typed.
 */
export function LanguageSwitch({
  current,
  locales,
  publicId,
  back = 'invitation',
  label,
}: {
  current: Locale;
  locales: readonly Locale[];
  publicId: string;
  back?: 'invitation' | 'rsvp';
  label: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (locales.length < 2) return null;

  const choose = (event: MouseEvent, locale: Locale) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    setLocaleCookie(locale);
    startTransition(() => router.refresh());
  };

  return (
    <nav aria-label={label} aria-busy={pending || undefined} className={css.switch}>
      {locales.map((locale) => (
        <a
          key={locale}
          href={`/g/${publicId}/language/${locale}?back=${back}`}
          hrefLang={locale}
          lang={locale}
          aria-label={`${LOCALE_NAMES[locale].short}, ${LOCALE_NAMES[locale].name}`}
          aria-current={locale === current ? 'true' : undefined}
          onClick={(event) => choose(event, locale)}
        >
          {LOCALE_NAMES[locale].short}
        </a>
      ))}
    </nav>
  );
}

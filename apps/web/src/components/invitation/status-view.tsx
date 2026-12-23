import type { Locale } from '@wp/config/locales';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Sprig } from '@/components/botanical/olive-branch';

export type StatusReason = 'revoked' | 'unknown' | 'busy' | 'closed' | 'unavailable';

/** Calm dead ends of guest links. They carry no names, dates or any other data. */
export async function StatusView({
  reason,
  locale,
  children,
}: {
  reason: StatusReason;
  locale?: Locale;
  /** The signature under a page that still belongs to a known wedding. */
  children?: ReactNode;
}) {
  const t = await (locale
    ? getTranslations({ locale, namespace: 'invitation' })
    : getTranslations('invitation'));
  return (
    <main
      data-guest
      lang={locale}
      className="flex min-h-dvh items-center justify-center px-6 py-12"
    >
      <div className="grid w-full max-w-md justify-items-center text-center">
        <Sprig className="mb-8 w-28" />
        <h1 className="font-display text-display-l">{t(`status.${reason}.title`)}</h1>
        <p className="mt-4 max-w-sm text-body-touch text-text-secondary">
          {t(`status.${reason}.body`)}
        </p>
        {children}
      </div>
    </main>
  );
}

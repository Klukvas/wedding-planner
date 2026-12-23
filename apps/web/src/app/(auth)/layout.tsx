import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { StationeryCard } from '@/components/auth/stationery-card';
import { LanguageRow } from '@/components/shell/language-row';
import { Wordmark } from '@/components/ui/wordmark';
import { ClientMessages } from '@/i18n/client-messages';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const locale = (await getLocale()) as Locale;
  const brand = getBrand();
  return (
    <ClientMessages namespaces={['auth']}>
      <div className="grid min-h-dvh md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex min-h-dvh flex-col px-4 md:px-10">
          <header className="flex h-16 items-center justify-between gap-4 md:h-20">
            <Link href={`/${locale}`} className="flex min-h-11 items-center rounded-m">
              <Wordmark name={brand.name} />
            </Link>
            <LanguageRow className="-mr-2" />
          </header>
          <main
            id="content"
            className="mx-auto flex w-full max-w-90 flex-1 flex-col justify-center pt-6 pb-12"
          >
            {children}
          </main>
        </div>
        <aside aria-hidden="true" className="mat sticky top-0 hidden h-dvh md:block">
          <div className="flex h-full items-center justify-center overflow-hidden p-10">
            <StationeryCard name={brand.name} tagline={brand.tagline[locale]} />
          </div>
        </aside>
      </div>
    </ClientMessages>
  );
}

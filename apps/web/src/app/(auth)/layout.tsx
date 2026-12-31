import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { BrandMark } from '@/components/access/brand-mark';
import { BrandTheme } from '@/components/access/brand-theme';
import { subdomainBrand } from '@/components/access/subdomain-brand';
import { StationeryCard } from '@/components/auth/stationery-card';
import { LanguageRow } from '@/components/shell/language-row';
import { cx } from '@/components/ui/cx';
import { Wordmark } from '@/components/ui/wordmark';
import { ClientMessages } from '@/i18n/client-messages';

export async function generateMetadata(): Promise<Metadata> {
  const studio = await subdomainBrand();
  return {
    robots: { index: false, follow: false },
    ...(studio && { title: { template: `%s · ${studio.name}`, default: studio.name } }),
  };
}

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const locale = (await getLocale()) as Locale;
  const brand = getBrand();
  // On a studio's own address the studio is the host: none of the product's name or slogan.
  const studio = await subdomainBrand();
  // The product's burgundy; a studio's address keeps the studio's accent instead.
  const page = (
    <div
      className={cx(
        'grid min-h-dvh md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]',
        !studio && 'palette-public',
      )}
    >
      {/* Blue ground with a white card, as the cabinet will look after sign-in. */}
      <div className="tone-blue flex min-h-dvh flex-col px-4 md:px-10">
        <header className="flex h-16 items-center justify-between gap-4 md:h-20">
          {studio ? (
            <BrandMark brand={studio} />
          ) : (
            <Link href={`/${locale}`} className="flex min-h-11 items-center rounded-m">
              <Wordmark name={brand.name} />
            </Link>
          )}
          <LanguageRow className="-mr-2" />
        </header>
        <main
          id="content"
          className="mx-auto flex w-full max-w-106 flex-1 flex-col justify-center pt-6 pb-12"
        >
          {/* The card's padding is added to the width, so the form keeps its 360px column. White on
              blue already reads as a card; the soft line is only a quiet edge, not a frame. */}
          <div className="rounded-l bg-surface p-5 shadow-[0_0_0_1px_var(--color-line-soft)] md:p-8">
            {children}
          </div>
        </main>
        {studio?.poweredBy ? (
          <p className="pb-4 text-center text-caption text-text-muted">{brand.name}</p>
        ) : null}
      </div>
      <aside aria-hidden="true" className="tone-hero sticky top-0 hidden h-dvh md:block">
        <div className="flex h-full items-center justify-center overflow-hidden p-10">
          {studio ? (
            <StationeryCard name="" tagline={studio.name} />
          ) : (
            <StationeryCard name={brand.name} tagline={brand.tagline[locale]} />
          )}
        </div>
      </aside>
    </div>
  );
  return (
    <ClientMessages namespaces={['auth']}>
      {studio ? <BrandTheme accent={studio.accentColor}>{page}</BrandTheme> : page}
    </ClientMessages>
  );
}

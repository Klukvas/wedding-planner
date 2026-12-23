import { getBrand } from '@wp/config/brand';
import { isLocale } from '@wp/config/locales';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { OliveBranch } from '@/components/botanical/olive-branch';
import { LanguageRow } from '@/components/shell/language-row';
import { ButtonLink } from '@/components/ui/button';
import { Wordmark } from '@/components/ui/wordmark';

export default async function LandingPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const t = await getTranslations({ locale, namespace: 'landing' });
  const brand = getBrand();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-16 items-center justify-between gap-4 border-b border-line px-4 md:px-12">
        <Wordmark name={brand.name} />
        <LanguageRow localizedPath className="-mr-2" />
      </header>
      <main
        id="content"
        className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-4 py-12 text-center"
      >
        <OliveBranch width={600} height={200} className="mb-6 max-w-80 text-text-secondary" />
        <h1 className="font-display text-marketing-h1-mobile md:text-marketing-h1">{t('title')}</h1>
        <p className="mt-4 max-w-md text-body-touch text-text-secondary">{brand.tagline[locale]}</p>
        <div className="mt-8 flex flex-wrap justify-center gap-2">
          <ButtonLink href="/register" variant="primary" size="lg">
            {t('start')}
          </ButtonLink>
          <ButtonLink href="/login" variant="quiet" size="lg">
            {t('signIn')}
          </ButtonLink>
        </div>
      </main>
    </div>
  );
}

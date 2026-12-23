import { getBrand } from '@wp/config/brand';
import { isLocale } from '@wp/config/locales';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

export default async function LandingPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const t = await getTranslations({ locale, namespace: 'landing' });
  const brand = getBrand();
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-4 px-6">
      <p className="text-sm tracking-widest uppercase">{brand.name}</p>
      <h1 className="text-4xl">{t('title')}</h1>
      <p>{brand.tagline[locale]}</p>
    </main>
  );
}

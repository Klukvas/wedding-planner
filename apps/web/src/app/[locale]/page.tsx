import { isLocale } from '@wp/config/locales';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Abilities } from '@/components/landing/abilities';
import { Hero } from '@/components/landing/hero';
import { Guests, Hall, Invitations, PricingTeaser } from '@/components/landing/home';
import { publicMetadata } from '@/components/landing/metadata';
import { PageShell } from '@/components/landing/page-shell';
import { Closing, Faq } from '@/components/landing/parts';
import { questions } from '@/components/landing/questions';

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? publicMetadata(locale, 'home') : {};
}

export default async function LandingPage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const [t, faq] = await Promise.all([
    getTranslations({ locale, namespace: 'landing' }),
    questions(locale, ['free', 'guests', 'languages', 'planner', 'pay', 'diet', 'after']),
  ]);
  return (
    <PageShell locale={locale} page="home">
      <Hero locale={locale} />
      <Invitations locale={locale} />
      <Hall locale={locale} />
      <Guests locale={locale} />
      <Abilities locale={locale} />
      <PricingTeaser locale={locale} />
      <Faq id="faq-title" title={t('faq.title')} items={faq} tone="blue" />
      <Closing title={t('end.title')} href="/register" action={t('end.cta')} />
    </PageShell>
  );
}

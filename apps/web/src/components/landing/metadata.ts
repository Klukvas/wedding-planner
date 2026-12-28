import { getBrand } from '@wp/config/brand';
import { LOCALES, type Locale } from '@wp/config/locales';
import { webOrigin } from '@wp/config/runtime';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { sales } from '@/lib/server/sales';
import { OG_SIZE } from '@/templates/og/image';
import { languagePaths, pagePath, type PublicPage } from './site';

const OG_LOCALES: Record<Locale, string> = { uk: 'uk_UA', pl: 'pl_PL', en: 'en_US' };

export async function publicMetadata(locale: Locale, page: PublicPage): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: 'landing' });
  const title = t(`meta.${page}Title`);
  const { state, studios } = await sales();
  const description =
    page === 'pricing' && state !== 'on'
      ? t(state === 'off' ? 'pricing.closed' : 'pricing.overview')
      : page === 'studios' && !studios
        ? t(state === 'off' ? 'studios.closed' : 'studios.lead')
        : t(`meta.${page}Description`);
  const { name } = getBrand();
  return {
    metadataBase: new URL(webOrigin()),
    title,
    description,
    alternates: { canonical: pagePath(locale, page), languages: languagePaths(page) },
    openGraph: {
      type: 'website',
      siteName: name,
      title,
      description,
      url: pagePath(locale, page),
      locale: OG_LOCALES[locale],
      alternateLocale: LOCALES.filter((other) => other !== locale).map((l) => OG_LOCALES[l]),
      images: [{ url: `/${locale}/opengraph-image`, ...OG_SIZE, alt: t('title') }],
    },
    twitter: { card: 'summary_large_image' },
  };
}

import { getBrand } from '@wp/config/brand';
import { webOrigin } from '@wp/config/runtime';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { findPublicWedding, siteOf } from '@/components/invitation/guest-data';
import { longDate } from '@/lib/format';

type Props = { params: Promise<{ publicId: string }> };

/**
 * Wedding-wide preview for messengers: the couple and the date, never a household. It is the
 * same for every visitor, so it uses the wedding's own language.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const wedding = await findPublicWedding((await params).publicId);
  // A dead address still needs a title; a "not found" thrown from here would leave none.
  if (!wedding) {
    const t = await getTranslations('invitation');
    return { title: { absolute: t('status.unknown.title') }, robots: { index: false } };
  }
  const locale = wedding.defaultLocale;
  const t = await getTranslations({ locale, namespace: 'invitation' });
  const title = t('names', { first: wedding.partner1Name, second: wedding.partner2Name });
  const description =
    siteOf(wedding)?.content[locale]?.shareText ||
    t('meta.description', { date: longDate(wedding.date, locale) });
  return {
    metadataBase: new URL(webOrigin()),
    title: { absolute: title },
    description,
    robots: { index: false, follow: false },
    openGraph: {
      type: 'website',
      title,
      description,
      siteName: siteOf(wedding)?.brand?.name ?? getBrand().name,
      locale,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

export default function GuestLayout({ children }: { children: ReactNode }) {
  return children;
}

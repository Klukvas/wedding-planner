import { isLocale } from '@wp/config/locales';
import { notFound } from 'next/navigation';
import { landingPreview } from '@/components/landing/og';
import { OG_SIZE } from '@/templates/og/shared';

export const size = OG_SIZE;
export const contentType = 'image/png';

export default async function OpenGraphImage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return landingPreview(locale);
}

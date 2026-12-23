import { getTranslations } from 'next-intl/server';
import { loadPublicWedding, siteOf } from '@/components/invitation/guest-data';
import { OG_SIZE, previewImage } from '@/templates/og/image';
import { getTemplate } from '@/templates/registry';
import { templateLook } from '@/templates/scope';

export const size = OG_SIZE;
export const contentType = 'image/png';
export const alt = 'Wedding invitation';

export default async function OpenGraphImage({
  params,
}: {
  params: Promise<{ publicId: string }>;
}) {
  const wedding = await loadPublicWedding((await params).publicId);
  const t = await getTranslations({ locale: wedding.defaultLocale, namespace: 'invitation' });
  const site = siteOf(wedding);
  const template = getTemplate(site?.templateKey);
  return previewImage({
    template,
    look: templateLook(template, site?.tokens),
    partners: [wedding.partner1Name, wedding.partner2Name],
    connector: t('card.connector'),
    date: wedding.date,
  });
}

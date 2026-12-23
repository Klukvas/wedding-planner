import { getBrand } from '@wp/config/brand';
import { isLocale } from '@wp/config/locales';
import type { SiteEditorDto } from '@wp/core/contracts/site';
import { getTranslations } from 'next-intl/server';
import { GuestPreview } from '@/components/site/guest-preview';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';

export default async function GuestPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ lang?: string }>;
}) {
  const wedding = await requireWedding((await params).id);
  const site = await apiGet<SiteEditorDto>(`/weddings/${wedding.id}/site`);
  const { lang } = await searchParams;
  const locale =
    isLocale(lang) && site.wedding.locales.includes(lang) ? lang : site.wedding.defaultLocale;
  const t = await getTranslations('site.editor');
  return (
    <GuestPreview
      view={site}
      locale={locale}
      brandName={getBrand().name}
      base={`/app/w/${wedding.id}/invitation`}
      labels={{
        title: t('preview.label'),
        back: t('backToEditor'),
        language: t('preview.language'),
      }}
    />
  );
}

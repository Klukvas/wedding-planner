import { getBrand } from '@wp/config/brand';
import { getFeatures } from '@wp/config/features';
import type { StudioBrandDto } from '@wp/core/contracts/studio';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { BrandScreen } from '@/components/studio/brand/brand-screen';
import { requireStudio } from '@/components/studio/server';
import { apiGet } from '@/lib/server/api';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('brand.title') };
}

export default async function BrandPage() {
  if (!getFeatures().studioBranding) notFound();
  const { studio } = await requireStudio();
  return (
    <UntilReady>
      <BrandScreen
        key={studio.id}
        studioId={studio.id}
        studioName={studio.name}
        initial={await apiGet<StudioBrandDto>(`/studios/${studio.id}/brand`)}
        owner={studio.role === 'owner'}
        writable={studio.subscriptionActive && !studio.readOnly}
        product={getBrand().name}
      />
    </UntilReady>
  );
}

import { getBrand } from '@wp/config/brand';
import { getFeatures } from '@wp/config/features';
import type { StudioBillingDto } from '@wp/core/contracts/billing';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { studioSection } from '@/components/billing/origin';
import { StudioBilling } from '@/components/billing/studio-billing';
import { requireStudio } from '@/components/studio/server';
import { PageHeader } from '@/components/ui/page-header';
import { ClientMessages } from '@/i18n/client-messages';
import { apiGet } from '@/lib/server/api';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('billing'))('studio.title') };
}

export default async function StudioBillingPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string | string[]; from?: string | string[] }>;
}) {
  const [{ studio }, query] = await Promise.all([requireStudio(), searchParams]);
  const t = await getTranslations('billing');
  const initial = await apiGet<StudioBillingDto>(`/studios/${studio.id}/billing`).catch(() => null);
  if (!initial)
    return <PageHeader title={t('studio.title')} description={t('sales.billingDown')} />;
  return (
    <ClientMessages namespaces={['billing', 'access', 'studio']}>
      <PageHeader title={t('studio.title')} />
      <UntilReady>
        <StudioBilling
          key={studio.id}
          studioId={studio.id}
          initial={initial}
          owner={studio.role === 'owner'}
          brandingOn={getFeatures().studioBranding}
          checkoutId={typeof query.checkout === 'string' ? query.checkout : null}
          supportEmail={getBrand().supportEmail}
          timeZone="UTC"
          from={studioSection(query.from)}
        />
      </UntilReady>
    </ClientMessages>
  );
}

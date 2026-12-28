import { getBrand } from '@wp/config/brand';
import { getFeatures } from '@wp/config/features';
import type { WeddingBillingDto } from '@wp/core/contracts/billing';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CoupleBilling, type PlanRow } from '@/components/billing/couple-billing';
import { lockedSection } from '@/components/billing/origin';
import { planRows } from '@/components/billing/plan-rows';
import { PageHeader } from '@/components/ui/page-header';
import { NoAccess } from '@/components/wedding/no-access';
import { ClientMessages } from '@/i18n/client-messages';
import { apiGet } from '@/lib/server/api';
import { sales } from '@/lib/server/sales';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('billing'))('title') };
}

export default async function BillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ checkout?: string | string[]; from?: string | string[] }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const wedding = await requireWedding(id);
  const t = await getTranslations('billing');
  if (!wedding.access.billing) {
    return <NoAccess title={t('title')} description={t('helper')} />;
  }
  const [billing, pricing] = await Promise.all([
    apiGet<WeddingBillingDto>(`/weddings/${encodeURIComponent(id)}/billing`).catch(() => null),
    sales(),
  ]);
  if (!billing) return <PageHeader title={t('title')} description={t('sales.billingDown')} />;
  const rows: PlanRow[] = planRows(pricing, getFeatures());

  return (
    <ClientMessages namespaces={['billing', 'access']}>
      <PageHeader
        title={t('title')}
        description={billing.salesEnabled ? t('description') : undefined}
      />
      <UntilReady>
        <CoupleBilling
          weddingId={id}
          initial={billing}
          rows={rows}
          role={wedding.role}
          canPay={Boolean(wedding.access.billing.write) && !wedding.archived}
          archived={wedding.archived}
          timeZone={wedding.timezone}
          supportEmail={getBrand().supportEmail}
          from={lockedSection(query.from)}
          checkoutId={typeof query.checkout === 'string' ? query.checkout : null}
        />
      </UntilReady>
    </ClientMessages>
  );
}

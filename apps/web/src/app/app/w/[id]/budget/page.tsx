import { getFeatures } from '@wp/config/features';
import type { BudgetDto } from '@wp/core/contracts/budget';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { BudgetScreen } from '@/components/budget/budget-screen';
import { NoAccess } from '@/components/wedding/no-access';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export default async function BudgetPage({ params }: { params: Promise<{ id: string }> }) {
  if (!getFeatures().budget) notFound();
  const wedding = await requireWedding((await params).id);
  if (!wedding.access.budget) {
    const t = await getTranslations('budget');
    return <NoAccess title={t('title')} description={t('noAccess')} />;
  }
  const budget = await apiGet<BudgetDto>(`/weddings/${wedding.id}/budget`);
  return (
    <UntilReady>
      <BudgetScreen weddingId={wedding.id} timezone={wedding.timezone} initial={budget} />
    </UntilReady>
  );
}

import { getBrand } from '@wp/config/brand';
import { LOCALES } from '@wp/config/locales';
import { getFeatures } from '@wp/config/features';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { DayPlan } from '@/components/timeline/day-plan';
import { UntilReady } from '@/components/ui/until-ready';
import { NoAccess } from '@/components/wedding/no-access';
import { timelineMessages, type ShareSettings } from '@/i18n/timeline-messages';
import { requireWedding } from '@/lib/server/session';

export default async function TimelinePage({ params }: { params: Promise<{ id: string }> }) {
  if (!getFeatures().timeline) notFound();
  const wedding = await requireWedding((await params).id);
  if (!wedding.access.timeline) {
    const t = await getTranslations('timeline');
    return <NoAccess title={t('title')} description={t('noAccess')} />;
  }
  const messages = await Promise.all(
    LOCALES.map(async (locale) => [locale, await timelineMessages(locale)] as const),
  );
  return (
    <UntilReady>
      <DayPlan
        weddingId={wedding.id}
        sharing={{
          brandName: getBrand().name,
          messages: Object.fromEntries(messages) as ShareSettings['messages'],
        }}
        canPrint={Boolean(wedding.access.print)}
        defaultLocale={wedding.defaultLocale}
      />
    </UntilReady>
  );
}

import { getFeatures } from '@wp/config/features';
import type { Locale } from '@wp/config/locales';
import type { EventListDto } from '@wp/core/contracts/events';
import type { ExportListDto } from '@wp/core/contracts/print';
import type { TimelineDto, TimelineShareDto } from '@wp/core/contracts/timeline';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { eventName } from '@/components/events/event-text';
import { TimelineScreen } from '@/components/timeline/timeline-screen';
import { NoAccess } from '@/components/wedding/no-access';
import { longDate } from '@/lib/format';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export default async function TimelinePage({ params }: { params: Promise<{ id: string }> }) {
  if (!getFeatures().timeline) notFound();
  const wedding = await requireWedding((await params).id);
  if (!wedding.access.timeline) {
    const t = await getTranslations('timeline');
    return <NoAccess title={t('title')} description={t('noAccess')} />;
  }
  const base = `/weddings/${wedding.id}`;
  const locale = (await getLocale()) as Locale;
  const [timeline, schedule, shares, exports, kinds] = await Promise.all([
    apiGet<TimelineDto>(`${base}/timeline`),
    apiGet<EventListDto>(`${base}/events`),
    apiGet<TimelineShareDto[]>(`${base}/timeline/shares`),
    wedding.access.print ? apiGet<ExportListDto>(`${base}/exports`) : null,
    getTranslations('events.kind'),
  ]);
  return (
    <UntilReady>
      <TimelineScreen
        weddingId={wedding.id}
        events={timeline.events.map((event) => ({
          id: event.id,
          name: eventName(
            { kind: event.kind as Parameters<typeof kinds>[0], title: event.title },
            locale,
            (kind) => kinds(kind),
          ),
          date: longDate(event.date, locale),
          startTime: schedule.events.find((e) => e.id === event.id)?.startTime ?? '',
        }))}
        initial={timeline}
        initialShares={shares}
        defaultLocale={wedding.defaultLocale}
        printHref={exports?.pdfIncluded ? `/app/w/${wedding.id}/print` : null}
      />
    </UntilReady>
  );
}

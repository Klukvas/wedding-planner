'use client';

import { useQuery } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventListDto } from '@wp/core/contracts/events';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { eventName } from '@/components/events/event-text';
import { PageHeader } from '@/components/ui/page-header';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import type { ShareSettings } from '@/i18n/timeline-messages';
import { dayPlanReader, planEventsKey } from '@/lib/query/day-plan';
import { longDate } from '@/lib/format';
import { Contacts } from './contacts';
import { QueryError } from './query-state';
import { TimelineScreen } from './timeline-screen';

export function DayPlan(props: {
  weddingId: string;
  defaultLocale: Locale;
  canPrint: boolean;
  sharing: ShareSettings;
}) {
  const { weddingId } = props;
  const t = useTranslations('timeline');
  const kinds = useTranslations('events.kind');
  const locale = useLocale() as Locale;
  const tab = useSearchParams().get('tab') === 'contacts' ? 'contacts' : 'schedule';
  const select = (value: string) => {
    const url = new URL(window.location.href);
    if ((url.searchParams.get('tab') === 'contacts' ? 'contacts' : 'schedule') === value) return;
    if (value === 'contacts') url.searchParams.set('tab', value);
    else url.searchParams.delete('tab');
    window.history.pushState(null, '', url);
  };
  const query = useQuery({
    queryKey: planEventsKey(weddingId),
    refetchOnMount: 'always',
    queryFn: dayPlanReader<EventListDto>(`/weddings/${weddingId}/events`),
  });
  const events = (query.data?.events ?? []).map((event) => ({
    id: event.id,
    name: eventName(event, locale, (kind) => kinds(kind)),
    date: longDate(event.date, locale),
    startTime: event.startTime,
  }));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Tabs value={tab} onValueChange={select}>
        <TabList aria-label={t('title')}>
          <Tab className="max-md:flex-1" value="schedule">
            {t('schedule')}
          </Tab>
          <Tab className="max-md:flex-1" value="contacts">
            {t('contacts.title')}
          </Tab>
        </TabList>
        {query.isError ? <QueryError query={query} /> : null}
        <TabPanel value="schedule" className="pt-6">
          <TimelineScreen {...props} events={events} />
        </TabPanel>
        <TabPanel value="contacts" className="pt-6">
          <Contacts weddingId={weddingId} events={events} />
        </TabPanel>
      </Tabs>
    </>
  );
}

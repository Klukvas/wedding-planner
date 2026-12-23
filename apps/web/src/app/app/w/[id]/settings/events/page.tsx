import type { EventListDto } from '@wp/core/contracts/events';
import type { GuestListDto } from '@wp/core/contracts/guests';
import { getTranslations } from 'next-intl/server';
import { EventsSettings } from '@/components/events/events-settings';
import { NoAccess } from '@/components/wedding/no-access';
import { ClientMessages } from '@/i18n/client-messages';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export default async function EventsSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  if (!wedding.access.settings) {
    const t = await getTranslations('settings');
    return <NoAccess title={t('events.tab')} description={t('noAccess')} />;
  }
  const [events, guests] = await Promise.all([
    apiGet<EventListDto>(`/weddings/${wedding.id}/events`),
    wedding.access.guests ? apiGet<GuestListDto>(`/weddings/${wedding.id}/guests`) : null,
  ]);
  return (
    <ClientMessages namespaces={['settings', 'events']}>
      <UntilReady>
        <EventsSettings
          weddingId={wedding.id}
          initial={events}
          weddingDate={wedding.date}
          locales={wedding.locales}
          households={guests?.totals.households ?? 0}
          canWrite={wedding.access.settings.write}
        />
      </UntilReady>
    </ClientMessages>
  );
}

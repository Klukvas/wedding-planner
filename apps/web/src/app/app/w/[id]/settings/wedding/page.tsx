import type { Locale } from '@wp/config/locales';
import type { EventListDto } from '@wp/core/contracts/events';
import type { WeddingSettingsDto } from '@wp/core/contracts/wedding';
import { getLocale, getTranslations } from 'next-intl/server';
import { eventName } from '@/components/events/event-text';
import { NoAccess } from '@/components/wedding/no-access';
import { WeddingSettings } from '@/components/wedding/wedding-settings';
import { ClientMessages } from '@/i18n/client-messages';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';

export default async function WeddingSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  if (!wedding.access.settings) {
    const t = await getTranslations('settings');
    return <NoAccess title={t('wedding.tab')} description={t('noAccess')} />;
  }
  const [settings, { events }] = await Promise.all([
    apiGet<WeddingSettingsDto>(`/weddings/${wedding.id}/settings`),
    apiGet<EventListDto>(`/weddings/${wedding.id}/events`),
  ]);
  const kinds = await getTranslations('events.kind');
  const locale = (await getLocale()) as Locale;
  return (
    <ClientMessages namespaces={['settings', 'wedding']}>
      <WeddingSettings
        // A moved date rebuilds the forms from what the server holds now.
        key={`${settings.date}/${settings.timezone}`}
        weddingId={wedding.id}
        settings={settings}
        canWrite={wedding.access.settings.write}
        movingEvents={events
          .filter((event) => event.date === settings.date)
          .map((event) => eventName(event, locale, (kind) => kinds(kind)))}
      />
    </ClientMessages>
  );
}

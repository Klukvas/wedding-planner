import type { Locale } from '@wp/config/locales';
import type { EventListDto } from '@wp/core/contracts/events';
import type { WeddingPrivacyDto } from '@wp/core/contracts/privacy';
import type { WeddingSettingsDto } from '@wp/core/contracts/wedding';
import { getLocale, getTranslations } from 'next-intl/server';
import { eventName } from '@/components/events/event-text';
import { WeddingPrivacy } from '@/components/privacy/wedding-privacy';
import { NoAccess } from '@/components/wedding/no-access';
import { WeddingSettings } from '@/components/wedding/wedding-settings';
import { ClientMessages } from '@/i18n/client-messages';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export default async function WeddingSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  if (!wedding.access.settings) {
    const t = await getTranslations('settings');
    return <NoAccess title={t('wedding.tab')} description={t('noAccess')} />;
  }
  const [settings, { events }, privacy] = await Promise.all([
    apiGet<WeddingSettingsDto>(`/weddings/${wedding.id}/settings`),
    apiGet<EventListDto>(`/weddings/${wedding.id}/events`),
    apiGet<WeddingPrivacyDto>(`/weddings/${wedding.id}/privacy`),
  ]);
  const kinds = await getTranslations('events.kind');
  const locale = (await getLocale()) as Locale;
  return (
    <ClientMessages namespaces={['settings', 'wedding', 'privacy', 'access']}>
      <UntilReady>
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
      </UntilReady>
      <UntilReady>
        <WeddingPrivacy
          weddingId={wedding.id}
          initial={privacy}
          timeZone={wedding.timezone}
          dietary={Boolean(wedding.access.dietary)}
          canDelete={wedding.access.settings.delete}
        />
      </UntilReady>
    </ClientMessages>
  );
}

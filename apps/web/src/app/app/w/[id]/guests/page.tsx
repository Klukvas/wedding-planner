import type { EventListDto } from '@wp/core/contracts/events';
import type { GuestListDto } from '@wp/core/contracts/guests';
import { getTranslations } from 'next-intl/server';
import { GuestsScreen } from '@/components/guests/guests-screen';
import { NoAccess } from '@/components/wedding/no-access';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export default async function GuestsPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  const { guests, dietary, invitation } = wedding.access;
  if (!guests) {
    const t = await getTranslations('guests');
    return <NoAccess title={t('title')} description={t('noAccess')} />;
  }
  const [list, events] = await Promise.all([
    apiGet<GuestListDto>(`/weddings/${wedding.id}/guests`),
    apiGet<EventListDto>(`/weddings/${wedding.id}/events`),
  ]);
  return (
    <UntilReady>
      <GuestsScreen
        weddingId={wedding.id}
        timezone={wedding.timezone}
        defaultLocale={wedding.defaultLocale}
        locales={wedding.locales}
        partners={[wedding.partner1Name, wedding.partner2Name]}
        archived={wedding.archived}
        initialList={list}
        initialEvents={events}
        access={{
          write: guests.write,
          delete: guests.delete,
          dietary: dietary ? { write: dietary.write } : null,
          invitation: invitation ? { write: invitation.write } : null,
        }}
      />
    </UntilReady>
  );
}

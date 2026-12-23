import type { EventListDto } from '@wp/core/contracts/events';
import { redirect } from 'next/navigation';
import { ImportFlow } from '@/components/guests/import-flow';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

export default async function ImportPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  // The guest list explains why there is nothing to import into.
  if (!wedding.access.guests?.write) redirect(`/app/w/${wedding.id}/guests`);
  const { events } = await apiGet<EventListDto>(`/weddings/${wedding.id}/events`);
  return (
    <UntilReady>
      <ImportFlow
        weddingId={wedding.id}
        events={events}
        locales={wedding.locales}
        defaultLocale={wedding.defaultLocale}
        canEnable={Boolean(wedding.access.settings?.write)}
      />
    </UntilReady>
  );
}

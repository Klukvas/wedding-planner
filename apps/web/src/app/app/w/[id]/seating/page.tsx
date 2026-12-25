import { getFeatures } from '@wp/config/features';
import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { FloorPayloadDto } from '@wp/core/contracts/floor';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { eventName } from '@/components/events/event-text';
import { SeatingPage } from '@/components/seating/seating-page';
import { Notice } from '@/components/ui/inline-error';
import { ApiError, apiGet } from '@/lib/server/api';
import { requireUser, requireWedding } from '@/lib/server/session';

async function loadFloor(path: string): Promise<FloorPayloadDto | null> {
  try {
    return await apiGet<FloorPayloadDto>(path);
  } catch (error) {
    // No plan yet: the editor offers to start one.
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ event?: string }>;
}) {
  const [wedding, me] = await Promise.all([requireWedding((await params).id), requireUser()]);
  const access = wedding.access.seating;
  if (!access) notFound();
  const base = `/weddings/${encodeURIComponent(wedding.id)}/events`;
  const { events } = await apiGet<{ events: EventDto[] }>(base);
  const t = await getTranslations('seating');
  const kinds = await getTranslations('events.kind');
  const locale = (await getLocale()) as Locale;
  if (events.length === 0) return <Notice>{t('noEvents')}</Notice>;

  const wanted = (await searchParams).event;
  // Seating is mostly about the dinner, so the editor opens there.
  const event =
    events.find((e) => e.id === wanted) ?? events.find((e) => e.kind === 'banquet') ?? events[0]!;
  const floor = await loadFloor(`${base}/${encodeURIComponent(event.id)}/floor`);

  return (
    <SeatingPage
      key={event.id}
      userId={me.user.id}
      weddingId={wedding.id}
      eventId={event.id}
      events={events.map((e) => ({
        id: e.id,
        name: eventName(e, locale, (kind) => kinds(kind)),
      }))}
      initial={floor}
      canCreate={access.write && !wedding.archived}
      versions={getFeatures().planVersions}
      live={Boolean(wedding.access.guests)}
    />
  );
}

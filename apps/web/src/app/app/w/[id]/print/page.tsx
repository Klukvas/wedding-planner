import { getFeatures } from '@wp/config/features';
import type { EventListDto } from '@wp/core/contracts/events';
import type { FinderSettingsDto } from '@wp/core/contracts/finder';
import type { FloorPayloadDto } from '@wp/core/contracts/floor';
import type { ExportListDto } from '@wp/core/contracts/print';
import type { SiteEditorDto } from '@wp/core/contracts/site';
import type { TimelineDto } from '@wp/core/contracts/timeline';
import type { WeddingSettingsDto } from '@wp/core/contracts/wedding';
import { getLocale, getTranslations } from 'next-intl/server';
import { eventName } from '@/components/events/event-text';
import { PrintScreen } from '@/components/print/print-screen';
import { NoAccess } from '@/components/wedding/no-access';
import { longDate } from '@/lib/format';
import { ApiError, apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import type { Locale } from '@wp/config/locales';
import { UntilReady } from '@/components/ui/until-ready';

/** A hall nobody has drawn yet is an ordinary state here. */
async function floorOf(path: string): Promise<FloorPayloadDto | null> {
  try {
    return await apiGet<FloorPayloadDto>(path);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export default async function PrintPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  const { print, seating, invitation, settings, dietary, timeline } = wedding.access;
  const t = await getTranslations('print');
  if (!print) return <NoAccess title={t('title')} description={t('noAccess')} />;

  const base = `/weddings/${wedding.id}`;
  const withTimeline = Boolean(timeline) && getFeatures().timeline;
  const locale = (await getLocale()) as Locale;
  const [exports, events, site, weddingSettings, finder, plan, templates, kinds] =
    await Promise.all([
      apiGet<ExportListDto>(`${base}/exports`),
      apiGet<EventListDto>(`${base}/events`),
      invitation ? apiGet<SiteEditorDto>(`${base}/site`) : null,
      settings ? apiGet<WeddingSettingsDto>(`${base}/settings`) : null,
      settings ? apiGet<FinderSettingsDto>(`${base}/finder`) : null,
      withTimeline ? apiGet<TimelineDto>(`${base}/timeline`) : null,
      getTranslations('invitation.templates'),
      getTranslations('events.kind'),
    ]);
  const floors = seating
    ? await Promise.all(events.events.map((e) => floorOf(`${base}/events/${e.id}/floor`)))
    : [];

  return (
    <UntilReady>
      <PrintScreen
        weddingId={wedding.id}
        couple={[wedding.partner1Name, wedding.partner2Name]}
        weddingDate={wedding.date}
        defaultLocale={wedding.defaultLocale}
        locales={wedding.locales}
        events={events.events.map((event, i) => ({
          id: event.id,
          kind: event.kind,
          name: eventName(event, locale, (kind) => kinds(kind)),
          date: longDate(event.date, locale),
          floor: floors[i] ?? null,
          timeline: plan?.events.find((e) => e.id === event.id)?.items ?? [],
        }))}
        seatingAccess={Boolean(seating)}
        theme={
          site
            ? {
                template: site.templateKey,
                name: templates(site.templateKey),
                tokens: site.tokens,
                editHref: invitation?.write ? `/app/w/${wedding.id}/invitation` : null,
              }
            : null
        }
        tableWarnings={finder?.tableWarnings ?? []}
        finder={
          weddingSettings
            ? {
                enabled: weddingSettings.finderEnabled,
                canChange: Boolean(settings?.write) && !wedding.archived,
              }
            : null
        }
        dietaryAllowed={Boolean(dietary)}
        timelineAllowed={withTimeline}
        canDelete={print.write}
        seatingHref={seating ? `/app/w/${wedding.id}/seating` : null}
        initialList={exports}
      />
    </UntilReady>
  );
}

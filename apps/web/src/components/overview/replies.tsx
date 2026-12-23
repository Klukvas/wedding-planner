import type { OverviewDto } from '@wp/core/contracts/wedding';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Meter } from '@/components/ui/meter';

export async function Replies({
  events,
  guestsHref,
}: {
  events: readonly (OverviewDto['events'][number] & { name: string })[];
  guestsHref: string | null;
}) {
  const t = await getTranslations('overview.replies');
  // A column of "0 of 0" says nothing that one line cannot.
  if (events.every((event) => event.invited === 0)) {
    return <p className="border-t border-line py-3 text-small text-text-muted">{t('nobody')}</p>;
  }
  return (
    <ul className="border-t border-line">
      {events.map((event) => {
        const content = (
          <>
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 font-medium wrap-anywhere">{event.name}</span>
              <span className="shrink-0 tabular-nums">
                {t('of', { coming: event.coming, invited: event.invited })}
              </span>
            </span>
            <Meter
              yes={event.coming}
              no={event.notComing}
              total={event.invited}
              className="mt-2 mb-1.5"
            />
            <span className="block text-caption text-text-muted tabular-nums">
              {event.invited === 0
                ? t('nobody')
                : t('rest', { declined: event.notComing, pending: event.pending })}
            </span>
          </>
        );
        return (
          <li key={event.eventId} className="border-b border-line">
            {guestsHref ? (
              <Link
                href={`${guestsHref}?event=${event.eventId}`}
                className="block py-3 -outline-offset-2 transition-colors hover:bg-surface"
              >
                {content}
              </Link>
            ) : (
              <div className="py-3">{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

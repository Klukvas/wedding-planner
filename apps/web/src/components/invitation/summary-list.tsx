import type { Locale } from '@wp/config/locales';
import { nameList } from './text';
import type { EventSummary } from '../rsvp/summary';

export interface SummaryLabels {
  attending: (count: number, names: string) => string;
  declined: (count: number, names: string) => string;
  pending: (names: string) => string;
}

/** The household's answers per event; usable from server and client components. */
export function SummaryList({
  events,
  titles,
  locale,
  labels,
  className,
}: {
  events: readonly EventSummary[];
  titles: ReadonlyMap<string, string>;
  locale: Locale;
  labels: SummaryLabels;
  className?: string;
}) {
  return (
    // A companion's name is the guest's own text: it wraps, however long.
    <dl className={`wrap-anywhere ${className ?? ''}`}>
      {events.map((event) => (
        <div key={event.eventId}>
          <dt>{titles.get(event.eventId)}</dt>
          {event.attending.length ? (
            <dd>{labels.attending(event.attending.length, nameList(event.attending, locale))}</dd>
          ) : null}
          {event.declined.length ? (
            <dd>{labels.declined(event.declined.length, nameList(event.declined, locale))}</dd>
          ) : null}
          {event.pending.length ? <dd>{labels.pending(nameList(event.pending, locale))}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

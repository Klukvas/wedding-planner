import type { Locale } from '@wp/config/locales';
import type { SiteEventDto } from '@wp/core/contracts/site';
import { CalendarPlus, MapPin } from 'lucide-react';
import { eventInstants, googleCalendarUrl } from './calendar';
import { eventLocation, eventTitle, mapLink } from './event-details';
import css from './invitation.module.css';
import { dayMonth, localized } from './text';
import type { Translate } from './translator';

const external = { target: '_blank', rel: 'noreferrer noopener' } as const;

/** Only the events this household is invited to; the API sends no others. */
export function Programme({
  events,
  locale,
  fallback,
  weddingDate,
  timezone,
  publicId,
  pageUrl,
  partners,
  calendar,
  t,
}: {
  events: readonly SiteEventDto[];
  locale: Locale;
  fallback: Locale;
  weddingDate: string;
  timezone: string;
  publicId: string;
  pageUrl: string;
  partners: readonly [string, string];
  /** False in previews: calendar files need a guest's own link. */
  calendar: boolean;
  t: Translate;
}) {
  if (events.length === 0) return null;
  return (
    <section aria-labelledby="programme-title">
      <h2 id="programme-title" className="sr-only">
        {t('programme')}
      </h2>
      <ol className={css.programme}>
        {events.map((event) => {
          const title = eventTitle(event, locale, fallback, t);
          const dress = localized(event.dressCode, locale, fallback);
          const about = localized(event.description, locale, fallback);
          const map = mapLink(event);
          return (
            <li key={event.id}>
              <p className={css.time}>
                <time dateTime={`${event.date}T${event.startTime}`}>{event.startTime}</time>
                {event.endTime ? <span>{t('until', { time: event.endTime })}</span> : null}
              </p>
              <div className={css.what}>
                <h3>{title}</h3>
                {event.date !== weddingDate ? <p>{dayMonth(event.date, locale)}</p> : null}
                {about ? <p className={css.about}>{about}</p> : null}
                {dress ? (
                  <p>
                    {t('dressCode')}: {dress}
                  </p>
                ) : null}
                {event.venueName || event.address || map ? (
                  <address className={css.place}>
                    <MapPin size={16} aria-hidden="true" />
                    <span>
                      {event.venueName ? <b>{event.venueName}</b> : null}
                      {event.address ? <span>{event.address}</span> : null}
                      {map ? (
                        <a href={map} {...external}>
                          {t('map')}
                        </a>
                      ) : null}
                    </span>
                  </address>
                ) : null}
                {calendar ? (
                  <ul className={css.links}>
                    <li>
                      <a href={`/g/${publicId}/calendar/${event.id}`}>
                        <CalendarPlus size={16} aria-hidden="true" />
                        {t('addToCalendar')}
                      </a>
                    </li>
                    <li>
                      <a
                        href={googleCalendarUrl({
                          uid: event.id,
                          title: t('calendarSummary', {
                            event: title,
                            first: partners[0],
                            second: partners[1],
                          }),
                          ...eventInstants(event, timezone),
                          location: eventLocation(event),
                          url: pageUrl,
                        })}
                        {...external}
                      >
                        {t('googleCalendar')}
                      </a>
                    </li>
                  </ul>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

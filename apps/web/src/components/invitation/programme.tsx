import type { Locale } from '@wp/config/locales';
import { CalendarPlus, MapPin } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { eventInstants, googleCalendarUrl } from './calendar';
import { eventLocation, eventTitle, mapLink, type GuestEvent } from './event-details';
import css from './invitation.module.css';
import { dayMonth, localized } from './text';

const external = { target: '_blank', rel: 'noreferrer noopener' } as const;

/** Only the events this household is invited to; the API sends no others. */
export async function Programme({
  events,
  locale,
  fallback,
  weddingDate,
  timezone,
  publicId,
  pageUrl,
  partners,
}: {
  events: readonly GuestEvent[];
  locale: Locale;
  fallback: Locale;
  weddingDate: string;
  timezone: string;
  publicId: string;
  pageUrl: string;
  partners: readonly [string, string];
}) {
  const t = await getTranslations({ locale, namespace: 'invitation' });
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
          const google = googleCalendarUrl({
            uid: event.id,
            title: t('calendarSummary', { event: title, first: partners[0], second: partners[1] }),
            ...eventInstants(event, timezone),
            location: eventLocation(event),
            url: pageUrl,
          });
          return (
            <li key={event.id}>
              <p className={css.time}>
                <time dateTime={`${event.date}T${event.startTime}`}>{event.startTime}</time>
                {event.endTime ? <span>{t('until', { time: event.endTime })}</span> : null}
              </p>
              <div className={css.what}>
                <h3>{title}</h3>
                {event.date !== weddingDate ? <p>{dayMonth(event.date, locale)}</p> : null}
                {event.venueName ? <p>{event.venueName}</p> : null}
                {event.address ? <p className={css.address}>{event.address}</p> : null}
                {about ? <p className={css.about}>{about}</p> : null}
                {dress ? (
                  <p>
                    {t('dressCode')}: {dress}
                  </p>
                ) : null}
                <ul className={css.links}>
                  {map ? (
                    <li>
                      <a href={map} {...external}>
                        <MapPin size={16} aria-hidden="true" />
                        {t('map')}
                      </a>
                    </li>
                  ) : null}
                  <li>
                    <a href={`/g/${publicId}/calendar/${event.id}`}>
                      <CalendarPlus size={16} aria-hidden="true" />
                      {t('addToCalendar')}
                    </a>
                  </li>
                  <li>
                    <a href={google} {...external}>
                      {t('googleCalendar')}
                    </a>
                  </li>
                </ul>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

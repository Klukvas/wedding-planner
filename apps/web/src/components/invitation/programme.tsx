import type { Locale } from '@wp/config/locales';
import type { SiteEventDto } from '@wp/core/contracts/site';
import { CalendarPlus, ChevronDown } from 'lucide-react';
import { eventInstants, googleCalendarUrl } from './calendar';
import { eventLocation, eventTitle, mapLink } from './event-details';
import css from './invitation.module.css';
import { dayMonth, localized, noWidow } from './text';
import type { Translate } from './translator';

const external = { target: '_blank', rel: 'noreferrer noopener' } as const;

/** Hours and minutes apart, so a template may stack them the way its card stacks the date. */
function Clock({ date, time }: { date: string; time: string }) {
  const [hours, minutes] = time.split(':');
  return (
    <time dateTime={`${date}T${time}`} data-part="clock">
      <span data-part="hours">{hours}</span>
      <span data-part="colon">:</span>
      <span data-part="minutes">{minutes}</span>
    </time>
  );
}

/**
 * Only the events this household is invited to; the API sends no others. The markup is the same
 * for every template and each one sets it its own way through the `data-part` hooks.
 */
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
    <section className={css.plan} data-part="plan" aria-labelledby="programme-title">
      <h2 id="programme-title" className={css.heading} data-part="heading">
        {t('programme')}
      </h2>
      <ol className={css.programme} data-part="events">
        {events.map((event) => {
          const title = eventTitle(event, locale, fallback, t);
          const dress = localized(event.dressCode, locale, fallback);
          const about = localized(event.description, locale, fallback);
          const map = mapLink(event);
          return (
            <li key={event.id} data-part="event">
              <p className={css.time} data-part="time">
                <Clock date={event.date} time={event.startTime} />
                {event.endTime ? (
                  <span data-part="until">{t('until', { time: event.endTime })}</span>
                ) : null}
              </p>
              <div className={css.what} data-part="what">
                <h3 data-part="title">{title}</h3>
                {event.date !== weddingDate ? <p>{dayMonth(event.date, locale)}</p> : null}
                {about ? <p className={css.about}>{noWidow(about)}</p> : null}
                {dress ? (
                  <p>
                    {t('dressCode')}: {noWidow(dress)}
                  </p>
                ) : null}
                {event.venueName || event.address ? (
                  <address className={css.place} data-part="place">
                    {event.venueName ? <b>{event.venueName}</b> : null}
                    {event.address ? <span>{event.address}</span> : null}
                  </address>
                ) : null}
              </div>
              {map || calendar ? (
                <div className={css.actions} data-part="actions">
                  {map ? (
                    <a className={css.action} href={map} {...external}>
                      {t('map')}
                    </a>
                  ) : null}
                  {calendar ? (
                    // One event's choices open at a time; no script is needed for either.
                    <details className={css.calendar} name="calendar">
                      <summary className={css.action}>
                        <CalendarPlus size={16} aria-hidden="true" />
                        {t('addToCalendar')}
                        <ChevronDown size={14} aria-hidden="true" />
                      </summary>
                      <ul>
                        <li>
                          <a className={css.action} href={`/g/${publicId}/calendar/${event.id}`}>
                            {t('calendarFile')}
                          </a>
                        </li>
                        <li>
                          <a
                            className={css.action}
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
                    </details>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

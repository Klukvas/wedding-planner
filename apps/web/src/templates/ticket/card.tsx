import { fitFontSize } from '@/lib/fit';
import art from '../art.module.css';
import { Picture } from '../picture';
import { idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';

/** A ticket with a tear-off stub: the pair on the main part, the day as a timetable. */
export function TicketCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  const [year, month, day] = data.date.split('-');
  return (
    <article className={css.card}>
      <div className={css.ticket}>
        <div className={css.main}>
          {data.photos?.background ? (
            <Picture image={data.photos.background} sizes="540px" alt="" className={art.wash} />
          ) : null}
          <p className={css.head}>
            <span>{data.overline}</span>
            <span aria-hidden="true">{`№ ${day}·${month}·${year!.slice(2)}`}</span>
          </p>
          <Names
            className={css.names}
            style={{
              fontSize: fitFontSize(data.partners, face, {
                ideal: idealSize(data.partners, 15, 4.5),
                room: 'var(--room)',
              }),
            }}
          >
            <span>{first}</span> <em>{data.connector}</em> <span>{second}</span>
          </Names>
          <p className={css.intro}>{data.intro}</p>
          <dl className={css.facts}>
            <div>
              <dt aria-hidden="true">{data.weekday}</dt>
              <dd>
                <span aria-hidden="true">{`${day}.${month}.${year}`}</span>
                <span className="sr-only">{data.dateText}</span>
              </dd>
            </div>
            {data.venue || data.city ? (
              <div>
                <dt aria-hidden="true">{data.city ?? ''}</dt>
                <dd>{data.venue ?? data.city}</dd>
              </div>
            ) : null}
          </dl>
        </div>
        <div className={css.perforation} aria-hidden="true" />
        <div className={css.stub}>
          {data.events.length ? (
            <ol className={css.timetable}>
              {data.events.slice(0, 5).map((event, index) => (
                <li key={index}>
                  <span>{event.time}</span>
                  <span>
                    {event.title}
                    {event.day ? <small>{event.day}</small> : null}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className={css.serial}>
              <span aria-hidden="true">{`${day} · ${month} · ${year}`}</span>
            </p>
          )}
        </div>
      </div>
    </article>
  );
}

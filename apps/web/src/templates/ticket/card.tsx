import { fitFontSize } from '@/lib/fit';
import art from '../art.module.css';
import { Picture } from '../picture';
import { idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';

const initial = (name: string) => Array.from(name.trim())[0]?.toLocaleUpperCase() ?? '';

/**
 * A ticket with a tear-off stub: the main part says whose wedding it is and when, the stub
 * whom it admits and where. It stands upright on a phone and lies flat once there is room.
 * No fact is printed twice.
 */
export function TicketCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  const [year, month, day] = data.date.split('-');
  const { labels, seats, firstEvent } = data;
  const place = data.venue ?? data.city;
  return (
    <article className={css.card}>
      <div className={css.ticket}>
        <div className={css.main}>
          {data.photos?.background ? (
            <Picture image={data.photos.background} sizes="540px" alt="" className={art.wash} />
          ) : null}
          <p className={css.head}>{data.overline}</p>
          <Names
            className={css.names}
            style={{
              // The names are set in capitals at 0.82 of this size, so both are measured so.
              fontSize: fitFontSize(
                data.partners.map((name) => name.toLocaleUpperCase()),
                face,
                { ideal: idealSize(data.partners, 15, 6.5), room: '(var(--room)) / 0.82' },
              ),
            }}
          >
            <span>{first}</span> <em>{data.connector}</em> <span>{second}</span>
          </Names>
          <p className={css.intro}>{data.intro}</p>
          <p className={css.date} data-part="card-date">
            <span>{data.weekday}</span>
            <b>
              <span aria-hidden="true">{`${day}.${month}.${year}`}</span>
              <span className="sr-only">{data.dateText}</span>
            </b>
          </p>
        </div>
        <div className={css.perforation} aria-hidden="true" />
        <div className={css.stub}>
          <dl className={css.fields}>
            {seats ? (
              <div className={css.wide}>
                <dt>{labels.guest}</dt>
                <dd className={css.guest}>{data.addressees}</dd>
              </div>
            ) : null}
            {place ? (
              <div className={css.wide} data-part="card-place">
                <dt>{data.venue ? labels.place : labels.city}</dt>
                <dd>
                  {place}
                  {data.venue && data.city ? <span>{data.city}</span> : null}
                </dd>
              </div>
            ) : null}
            {firstEvent ? (
              <div>
                <dt>{labels.start}</dt>
                <dd>
                  <b>{firstEvent.time}</b>
                  <span>{firstEvent.title}</span>
                </dd>
              </div>
            ) : null}
            {seats ? (
              <div className={css.seats}>
                <dt>{labels.seats}</dt>
                <dd>
                  <b>{seats}</b>
                </dd>
              </div>
            ) : null}
          </dl>
          {/* Without a guest to name, the stub is marked with the couple's initials. */}
          {seats ? null : (
            <p className={css.mark} aria-hidden="true">
              {`${initial(first)} · ${initial(second)}`}
            </p>
          )}
        </div>
      </div>
    </article>
  );
}

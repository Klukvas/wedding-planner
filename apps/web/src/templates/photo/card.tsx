import { focusOf } from '@wp/core/site/media';
import { seamClear } from '@/components/site/crop';
import { fitFontSize } from '@/lib/fit';
import { Picture } from '../picture';
import { hasLongName, idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';

/**
 * The photograph takes the upper part and the names sit on a plate across the seam. Without one
 * it is a magazine cover set in type alone: the names fill a field of the accent colour.
 */
export function PhotoCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  const [year, month, day] = data.date.split('-');
  const photo = data.photos?.hero;
  const names = (className: string | undefined, cqi: number, rem: number, room: string) => (
    <Names
      className={className}
      style={{
        fontSize: fitFontSize(data.partners, face, {
          ideal: idealSize(data.partners, cqi, rem),
          room,
        }),
      }}
    >
      <span>{first}</span> <em>{data.connector}</em> <span>{second}</span>
    </Names>
  );
  const place = [data.venue, data.city].filter(Boolean).join(', ');
  const when = data.firstEvent ? `${data.weekday}, ${data.firstEvent.time}` : data.weekday;

  if (!photo) {
    return (
      <article className={`${css.card} ${css.typeset}`}>
        <div className={css.field}>
          <p className={css.masthead}>
            <span>{data.overline}</span>
            <span aria-hidden="true">{year}</span>
          </p>
          {names(css.cover, 19, 7, 'var(--room)')}
        </div>
        <div className={css.foot}>
          <p className={css.stamp} data-part="card-date">
            <span aria-hidden="true">
              {day}.{month}
            </span>
            <span className="sr-only">{data.dateText}</span>
          </p>
          <p className={css.where}>
            <span>{when}</span>
            {place ? <span>{place}</span> : null}
          </p>
          <p className={css.caption}>{data.intro}</p>
        </div>
      </article>
    );
  }
  return (
    <article className={seamClear(focusOf(photo)) ? css.card : `${css.card} ${css.below}`}>
      <div className={css.photo}>
        <Picture
          image={photo}
          sizes="(min-width: 900px) 50vw, 100vw"
          focus={focusOf(photo)}
          priority
        />
      </div>
      <div className={css.band}>
        {hasLongName(data.partners)
          ? names(css.names, 11, 3.75, '100cqi - 88px')
          : names(css.names, 14, 4.5, '100cqi - 88px')}
        <p className={css.date} data-part="card-date">
          <span aria-hidden="true">{`${day} · ${month} · ${year}`}</span>
          <span className="sr-only">{data.dateText}</span>
        </p>
        <p className={css.facts}>
          {place}
          {data.firstEvent ? <span>{when}</span> : null}
        </p>
        <p className={css.intro}>{data.intro}</p>
      </div>
    </article>
  );
}

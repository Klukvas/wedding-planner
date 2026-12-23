import { fitFontSize } from '@/lib/fit';
import { Picture } from '../picture';
import { hasLongName, idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';

/** "12 червня" from "12 червня 2027". */
const withoutYear = (dateText: string) => dateText.replace(/\s\d{4}$/, '');

/** A ruled gallery poster: date cells, giant offset names, a solid block with the date. */
export function PosterCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  const [year, month, day] = data.date.split('-');
  const photo = data.photos?.hero;
  return (
    <article
      className={[css.card, photo && css.pictured, hasLongName(data.partners) && css.long]
        .filter(Boolean)
        .join(' ')}
    >
      <p className={css.top} aria-hidden="true">
        <span>{withoutYear(data.dateText)}</span>
        <span>{data.weekday}</span>
        <span>{year}</span>
      </p>
      {photo ? (
        <Picture
          image={photo}
          sizes="(min-width: 900px) 50vw, 100vw"
          className={css.photo}
          priority
        />
      ) : null}
      <div className={css.stage}>
        <Names
          className={css.names}
          style={{
            fontSize: fitFontSize(data.partners, face, {
              // Beside a photograph the names give it room, and the faces stay whole.
              ideal: !photo
                ? idealSize(data.partners, 24, 9)
                : hasLongName(data.partners)
                  ? idealSize(data.partners, 11, 4.5)
                  : idealSize(data.partners, 14, 6),
              // The stylesheet knows how wide the column of the names is.
              room: 'var(--room)',
            }),
          }}
        >
          <span>{first}</span>{' '}
          <span>
            <i>{data.connector}</i> {second}
          </span>
        </Names>
      </div>
      <p className={css.say}>{data.intro}</p>
      <div className={css.block}>
        <p className={css.big} data-part="card-date">
          <span aria-hidden="true">
            {day}.{month}
          </span>
          <span className="sr-only">{data.dateText}</span>
        </p>
        <p className={css.facts}>
          {data.venue ? <span>{data.venue}</span> : null}
          <span>{[data.city, data.firstEvent?.time].filter(Boolean).join(' · ')}</span>
        </p>
      </div>
    </article>
  );
}

import { fitFontSize } from '@/lib/fit';
import { Picture } from '../picture';
import { idealSize } from '../names';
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
    <article className={css.card}>
      <p className={css.top} aria-hidden="true">
        <span>{withoutYear(data.dateText)}</span>
        <span>{data.weekday}</span>
        <span>{year}</span>
      </p>
      <div className={css.stage}>
        <Names
          className={css.names}
          style={{
            fontSize: fitFontSize(data.partners, face, {
              ideal: idealSize(data.partners, 24, 9),
              // The second name starts behind the connector.
              room: '100cqi - 48px - 0.55em',
            }),
          }}
        >
          <span>{first}</span>{' '}
          <span>
            <i>{data.connector}</i> {second}
          </span>
        </Names>
      </div>
      {photo ? (
        <Picture
          image={photo}
          sizes="(min-width: 900px) 50vw, 100vw"
          className={css.photo}
          priority
        />
      ) : null}
      <p className={css.say}>{data.intro}</p>
      <div className={css.block}>
        <p className={css.big}>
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

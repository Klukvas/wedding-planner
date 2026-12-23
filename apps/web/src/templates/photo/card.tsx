import { fitFontSize } from '@/lib/fit';
import { Picture } from '../picture';
import { idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';

/** The photograph takes the upper part; the names sit on a plate across the seam. */
export function PhotoCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  const [year, month, day] = data.date.split('-');
  const photo = data.photos?.hero;
  const initial = (name: string) => (Array.from(name.trim())[0] ?? '').toLocaleUpperCase();
  return (
    <article className={css.card}>
      <div className={css.photo}>
        {photo ? (
          <Picture image={photo} sizes="(min-width: 900px) 50vw, 100vw" priority />
        ) : (
          <div className={css.initials} aria-hidden="true">
            <span>{initial(first)}</span>
            <i />
            <span>{initial(second)}</span>
          </div>
        )}
      </div>
      <div className={css.band}>
        <Names
          className={css.names}
          style={{
            fontSize: fitFontSize(data.partners, face, {
              ideal: idealSize(data.partners, 14, 4.5),
              room: '100cqi - 88px',
            }),
          }}
        >
          <span>{first}</span> <em>{data.connector}</em> <span>{second}</span>
        </Names>
        <p className={css.date}>
          <span aria-hidden="true">{`${day} · ${month} · ${year}`}</span>
          <span className="sr-only">{data.dateText}</span>
        </p>
        <p className={css.facts}>
          {[data.venue, data.city].filter(Boolean).join(', ')}
          {data.firstEvent ? (
            <span>
              {data.weekday}, {data.firstEvent.time}
            </span>
          ) : null}
        </p>
        <p className={css.intro}>{data.intro}</p>
      </div>
    </article>
  );
}

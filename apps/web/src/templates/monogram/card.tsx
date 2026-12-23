import { fitFontSize } from '@/lib/fit';
import art from '../art.module.css';
import { Picture } from '../picture';
import { idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';

const initial = (name: string) => (Array.from(name.trim())[0] ?? '').toLocaleUpperCase();

/** Two initials pressed blind into the whole sheet, small settings pinned to the corners. */
export function MonogramCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  const [year, month, day] = data.date.split('-');
  return (
    <article className={css.card}>
      {data.photos?.background ? (
        <Picture image={data.photos.background} sizes="720px" alt="" className={art.wash} />
      ) : null}
      <p className={css.initials} aria-hidden="true">
        <span>{initial(first)}</span>
        <span>{initial(second)}</span>
      </p>
      <div className={css.head}>
        <p className={css.intro}>{data.intro}</p>
        <p className={css.date}>
          <span aria-hidden="true">{`${day}.${month}`}</span>
          <span aria-hidden="true">{year}</span>
          <span className="sr-only">{data.dateText}</span>
        </p>
      </div>
      <div className={css.middle}>
        {data.photos?.monogram ? (
          <Picture
            image={data.photos.monogram}
            sizes="420px"
            alt=""
            className={`${art.emblem} ${css.wreath}`}
          />
        ) : null}
        <Names
          className={css.names}
          style={{
            fontSize: fitFontSize(data.partners, face, {
              ideal: idealSize(data.partners, 14, 4.5),
              room: '100cqi - 72px',
            }),
          }}
        >
          <span>{first}</span> <em>{data.connector}</em> <span>{second}</span>
        </Names>
      </div>
      <div className={css.foot}>
        <p>
          {data.venue ? <span>{data.venue}</span> : null}
          {data.city ? <span>{data.city}</span> : null}
        </p>
        <p>
          <span>{data.weekday}</span>
          {data.firstEvent ? <span>{data.firstEvent.time}</span> : null}
        </p>
      </div>
    </article>
  );
}

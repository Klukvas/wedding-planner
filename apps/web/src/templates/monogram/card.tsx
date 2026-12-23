import { fitFontSize, textEm } from '@/lib/fit';
import type { CSSProperties } from 'react';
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
  const initials = [initial(first), initial(second)].map((letter) => ({
    letter,
    em: textEm(letter, face),
  }));
  // The wider letter decides the size, so neither is cut by the edge of the sheet.
  const widest = Math.max(0.7, ...initials.map(({ em }) => em));
  return (
    <article className={css.card}>
      {data.photos?.background ? (
        <Picture image={data.photos.background} sizes="720px" alt="" className={art.wash} />
      ) : null}
      <p className={css.initials} style={{ '--glyph': widest } as CSSProperties} aria-hidden="true">
        {initials.map(({ letter, em }, i) => (
          // A box as wide as the glyph, so nothing moves when the face arrives.
          <span key={i} style={{ width: `${em}em` }}>
            {letter}
          </span>
        ))}
      </p>
      <div className={css.head}>
        <p className={css.intro}>{data.intro}</p>
        <p className={css.date} data-part="card-date">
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

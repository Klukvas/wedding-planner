import { fitFontSize } from '@/lib/fit';
import art from '../art.module.css';
import { Picture } from '../picture';
import { hasLongName, idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';

/** A written letter: ruled margin, place and date top right, salutation, hand signatures. */
export function LetterCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  return (
    <article className={hasLongName(data.partners) ? `${css.card} ${css.long}` : css.card}>
      {data.photos?.background ? (
        <Picture image={data.photos.background} sizes="540px" alt="" className={art.wash} />
      ) : null}
      <div className={css.sheet}>
        <p className={css.date} data-part="card-date">
          {data.city ? <span>{data.city},</span> : null}
          <span>{data.dateText}</span>
        </p>
        {data.photos?.vignette ? (
          <Picture
            image={data.photos.vignette}
            sizes="360px"
            alt=""
            className={`${art.emblem} ${css.vignette}`}
          />
        ) : null}
        {data.solo ? (
          <p className={css.salutation}>
            {data.addressees}
            <span className={css.dedication}>{data.salutation}</span>
          </p>
        ) : (
          <p className={css.salutation}>
            {data.salutation}
            <br />
            {data.addressees},
          </p>
        )}
        <p className={css.body}>{data.intro}</p>
        {data.venue || data.firstEvent ? (
          <p className={css.body}>
            {data.weekday}.{data.venue ? ` ${data.venue}.` : null}
            {data.firstEvent ? ` ${data.firstEvent.title}, ${data.firstEvent.time}.` : null}
          </p>
        ) : null}
        <Names
          className={css.names}
          style={{
            fontSize: fitFontSize(data.partners, face, {
              // A long signature is set smaller still, as a hand writing a long name would.
              ideal: idealSize(data.partners, 17, hasLongName(data.partners) ? 4.25 : 5),
              room: '100cqi - 92px',
            }),
          }}
        >
          <span>{first}</span> <em>{data.connector}</em> <span>{second}</span>
        </Names>
        <svg
          className={css.flourish}
          viewBox="0 0 220 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.2}
          strokeLinecap="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M4 17C44 5 74 21 112 13c28-6 40-12 46-7s-14 13-18 8 14-9 30-6 28 4 46-4" />
        </svg>
      </div>
    </article>
  );
}

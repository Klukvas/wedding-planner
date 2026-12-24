import { OliveBranch } from '@/components/botanical/olive-branch';
import { fitFontSize } from '@/lib/fit';
import art from '../art.module.css';
import { Picture } from '../picture';
import { idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';

/** Centred letterpress card: double hairline frame, engraved olive branch, vertical axis. */
export function OliveCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  const [year, month, day] = data.date.split('-');
  return (
    <article className={css.card}>
      {data.photos?.background ? (
        <Picture image={data.photos.background} sizes="540px" alt="" className={art.wash} />
      ) : null}
      <div className={css.frame}>
        {data.photos?.vignette ? (
          <Picture
            image={data.photos.vignette}
            sizes="460px"
            alt=""
            className={`${art.emblem} ${css.vignette}`}
          />
        ) : (
          <OliveBranch
            width={520}
            height={150}
            seed={7}
            leaves={17}
            fruits={5}
            className={css.branch}
          />
        )}
        <p className={css.intro}>{data.intro}</p>
        <Names
          className={css.names}
          style={{
            fontSize: fitFontSize(data.partners, face, {
              ideal: idealSize(data.partners, 19, 6),
              room: '100cqi - 84px',
            }),
          }}
        >
          <span>{first}</span> <em>{data.connector}</em> <span>{second}</span>
        </Names>
        <div className={css.date} data-part="card-date">
          <span>{data.weekday}</span>
          <b>
            <span aria-hidden="true">{`${day} · ${month} · ${year}`}</span>
            <span className="sr-only">{data.dateText}</span>
          </b>
          {data.city ? <span>{data.city}</span> : null}
        </div>
        {data.venue || data.firstEvent ? (
          <p className={css.venue}>
            {data.venue ? <span>{data.venue}</span> : null}
            {data.firstEvent ? (
              <span>
                {data.firstEvent.title} · {data.firstEvent.time}
              </span>
            ) : null}
          </p>
        ) : null}
        {data.photos?.monogram ? (
          <Picture
            image={data.photos.monogram}
            sizes="160px"
            alt=""
            className={`${art.emblem} ${css.seal}`}
          />
        ) : (
          <OliveBranch
            width={220}
            height={70}
            seed={3}
            leaves={8}
            fruits={2}
            scale={1.1}
            className={css.sprig}
          />
        )}
      </div>
    </article>
  );
}

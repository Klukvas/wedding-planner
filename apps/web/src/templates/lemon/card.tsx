import { fitFontSize } from '@/lib/fit';
import { idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';
import { CITRUS_VIEW, citrusBranch } from './citrus';

const BRANCH = citrusBranch();

/** A full-height double-line arch: fruit hangs from the crown, names sit low and centred. */
export function LemonCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  return (
    <article className={css.card}>
      <div className={css.arch}>
        <div className={css.bough}>
          <svg
            className={`botanical ${css.hang}`}
            preserveAspectRatio="xMinYMin meet"
            viewBox={`0 0 ${CITRUS_VIEW.width} ${CITRUS_VIEW.height}`}
            fill="none"
            stroke="currentColor"
            strokeWidth={1}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
            dangerouslySetInnerHTML={{ __html: BRANCH }}
          />
        </div>
        <p className={css.intro}>{data.intro}</p>
        <Names
          className={css.names}
          style={{
            fontSize: fitFontSize(data.partners, face, {
              ideal: idealSize(data.partners, 17, 5.25),
              room: '100cqi - 84px',
            }),
          }}
        >
          <span>{first}</span> <em>{data.connector}</em> <span>{second}</span>
        </Names>
        <p className={css.when} data-part="card-date">
          {data.dateText}
        </p>
        <p className={css.where}>{[data.venue, data.city].filter(Boolean).join(', ')}</p>
        {data.firstEvent ? (
          <p className={css.where}>
            {data.firstEvent.title} · {data.firstEvent.time}
          </p>
        ) : null}
      </div>
    </article>
  );
}

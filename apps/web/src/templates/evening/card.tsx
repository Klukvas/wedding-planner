import { fitFontSize } from '@/lib/fit';
import { idealSize } from '../names';
import type { CardProps } from '../types';
import css from './card.module.css';
import { UMBEL, UMBEL_VIEW } from './umbel';

/** Night card: the drawing bleeds off the top right, names flush left, stacked numeric date. */
export function EveningCard({ data, face, namesAs: Names = 'h1' }: CardProps) {
  const [first, second] = data.partners;
  const [year, month, day] = data.date.split('-');
  return (
    <article className={css.card}>
      <div className={css.sky}>
        <svg
          className={`botanical ${css.art}`}
          preserveAspectRatio="xMaxYMin meet"
          viewBox={`0 0 ${UMBEL_VIEW.width} ${UMBEL_VIEW.height}`}
          fill="none"
          stroke="currentColor"
          strokeWidth={0.9}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
          dangerouslySetInnerHTML={{ __html: UMBEL }}
        />
        <p className={css.over}>{data.overline}</p>
      </div>
      <Names
        className={css.names}
        style={{
          fontSize: fitFontSize(data.partners, face, {
            ideal: idealSize(data.partners, 20, 8),
            // The connector shares the second line with the second name.
            room: '100cqi - 56px - 0.55em',
          }),
        }}
      >
        <span>{first}</span>{' '}
        <span>
          <i>{data.connector}</i> {second}
        </span>
      </Names>
      <div className={css.foot}>
        <p className={css.big} data-part="card-date">
          <span aria-hidden="true">{day}</span>
          <span aria-hidden="true">{month}</span>
          <span className="sr-only">{data.dateText}</span>
        </p>
        <p className={css.facts}>
          <span>
            {data.weekday}, {year}
          </span>
          {data.venue ? <span>{data.venue}</span> : null}
          <span>{[data.city, data.firstEvent?.time].filter(Boolean).join(' · ')}</span>
        </p>
      </div>
    </article>
  );
}

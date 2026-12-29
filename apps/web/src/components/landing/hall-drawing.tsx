/**
 * The hall plan of the home page, drawn the way the editor draws it. Rendered finished on the
 * server; the motion lives in CSS and runs only under `[data-state='run']`, set by `Play`.
 */
import type { Locale } from '@wp/config/locales';
import { cx } from '@/components/ui/cx';
import css from './hall-drawing.module.css';
import { hallMarkup, type HallWords } from './hall-markup';
import { VIEW } from './hall-scene';

export type { HallWords } from './hall-markup';

/**
 * The editor's key to the chairs, under the plan. Only a key to the picture: the figure's text
 * description already says who sits where, so screen readers skip it.
 */
export function HallLegend({ taken, free }: { taken: string; free: string }) {
  const dot = 'size-2.5 shrink-0 rounded-full';
  return (
    <p
      aria-hidden="true"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-text-muted"
    >
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className={cx(dot, 'bg-text')} />
        {taken}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className={cx(dot, 'border border-control bg-table')} />
        {free}
      </span>
    </p>
  );
}

/** The markup is generated here from the scene and the page's own words, never from input. */
export function HallDrawing({ locale, words }: { locale: Locale; words: HallWords }) {
  return (
    <svg
      className={css.hall}
      viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`}
      width={VIEW.width}
      height={VIEW.height}
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: hallMarkup(locale, words) }}
    />
  );
}

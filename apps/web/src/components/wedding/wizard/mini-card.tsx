'use client';

import type { Locale } from '@wp/config/locales';
import { useTranslations } from 'next-intl';
import { OliveBranch } from '@/components/botanical/olive-branch';
import { cx } from '@/components/ui/cx';
import { longDate } from '@/lib/format';

export interface MiniCardProps {
  partner1: string;
  partner2: string;
  date: string;
  city: string;
  time: string;
  /** The language guests will read by default. */
  locale: Locale;
}

/** A name is never broken inside a word: the longest one sets the size. */
const sizeFor = (names: string[]) => {
  const longest = Math.max(...names.flatMap((n) => n.split(/[\s-]/).map((w) => w.length)));
  if (longest > 13) return 'text-display-s';
  if (longest > 9) return 'text-display-m';
  return 'text-display-l';
};

function useCard(props: MiniCardProps) {
  const t = useTranslations('wedding.card');
  return {
    first: props.partner1.trim() || t('first'),
    second: props.partner2.trim() || t('second'),
    and: t(`and.${props.locale}`),
    line: t(`line.${props.locale}`),
    date: props.date ? longDate(props.date, props.locale) : t('date'),
    city: props.city.trim() || t('city'),
  };
}

const faded = (filled: boolean) => (filled ? undefined : 'text-text-muted');

/** The invitation as it starts to look, filling in while the couple types. */
export function MiniCard(props: MiniCardProps) {
  const card = useCard(props);
  const size = sizeFor([card.first, card.second]);
  return (
    <div
      aria-hidden="true"
      lang={props.locale}
      className="paper w-full max-w-90 p-3 shadow-lift [font-variant-numeric:lining-nums]"
    >
      <div className="border border-line-strong p-1">
        <div className="flex flex-col items-center border border-line px-4 pt-8 pb-6 text-center">
          <OliveBranch
            width={200}
            height={72}
            leaves={11}
            fruits={3}
            seed={7}
            scale={1.7}
            className="mb-6 max-w-40 text-accent"
          />
          <p className={cx('font-display wrap-anywhere', size, faded(Boolean(props.partner1)))}>
            {card.first}
          </p>
          <p className="my-1 font-display text-display-s text-text-muted italic">{card.and}</p>
          <p className={cx('font-display wrap-anywhere', size, faded(Boolean(props.partner2)))}>
            {card.second}
          </p>
          <p className="mt-4 text-caption tracking-[0.18em] text-text-muted uppercase">
            {card.line}
          </p>
          <span className="my-4 h-px w-12 bg-line-strong" />
          <p className={cx('font-display text-display-s', faded(Boolean(props.date)))}>
            {card.date}
          </p>
          <p className={cx('mt-1 text-small', faded(Boolean(props.city)))}>
            {card.city}
            {props.time ? ` · ${props.time}` : ''}
          </p>
        </div>
      </div>
    </div>
  );
}

/** The same on a phone: one quiet band above the question. */
export function MiniStrip(props: MiniCardProps) {
  const card = useCard(props);
  return (
    <div aria-hidden="true" lang={props.locale} className="paper border border-line-strong p-1">
      <div className="border border-line px-3 py-2 text-center">
        <p className="font-display text-display-s text-balance wrap-anywhere">
          <span className={faded(Boolean(props.partner1))}>{card.first}</span>
          <span className="px-1.5 text-text-muted italic">{card.and}</span>
          <span className={faded(Boolean(props.partner2))}>{card.second}</span>
        </p>
        <p className="text-caption text-text-muted tabular-nums wrap-anywhere">
          {card.date} · {card.city}
        </p>
      </div>
    </div>
  );
}

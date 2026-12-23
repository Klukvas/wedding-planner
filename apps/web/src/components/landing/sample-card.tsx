import type { Locale } from '@wp/config/locales';
import type { CSSProperties } from 'react';
import { getTranslations } from 'next-intl/server';
import { buildCardData } from '@/components/invitation/card-data';
import { cx } from '@/components/ui/cx';
// Only the hero's template: the registry would bring every template's styles and fonts.
import { olive } from '@/templates/olive';
import { TemplateScope, templateLook } from '@/templates/scope';
import type { CardData } from '@/templates/types';
import css from './landing.module.css';

// The wedding of the demo data, so that the cards and the captured screens tell one story.
const DATE = '2027-06-19';

const EVENT = {
  id: 'sample',
  kind: 'ceremony',
  title: null,
  date: DATE,
  startTime: '14:00',
  endTime: null,
  address: null,
  mapUrl: null,
  latitude: null,
  longitude: null,
  dressCode: null,
  description: null,
} as const;

/** A made-up couple, the same on every card, and said to be made up beside them. */
export async function sampleCard(locale: Locale): Promise<CardData> {
  const t = await getTranslations({ locale, namespace: 'landing' });
  return buildCardData({
    locale,
    fallback: locale,
    wedding: {
      partner1Name: t('sample.first'),
      partner2Name: t('sample.second'),
      date: DATE,
      city: t('sample.city'),
    },
    events: [{ ...EVENT, venueName: t('sample.venue') }],
    addressees: [],
  });
}

/**
 * The card a guest sees, drawn by the template itself at phone size and scaled by the `--s` of
 * the class given to it.
 */
export function SampleCard({
  data,
  label,
  className,
}: {
  data: CardData;
  label: string;
  className?: string;
}) {
  const look = templateLook(olive);
  return (
    <div role="img" aria-label={label} className={cx(css.card, className)}>
      <div
        inert
        className={css.cardInner}
        // Ornaments sized from the window height follow the miniature's own.
        style={{ '--screen-h': '720px' } as CSSProperties}
      >
        <TemplateScope look={look} template={olive} className="grid grid-cols-1">
          <olive.Card data={data} face={look.display} namesAs="p" />
        </TemplateScope>
      </div>
    </div>
  );
}

import { Check, House, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { accentStyle } from '@/components/access/accent';
import { BrandMark } from '@/components/access/brand-mark';
import { Sprig } from '@/components/botanical/sprig';
import { Meter } from '@/components/ui/meter';
import type { PreviewBrand } from './preview-brand';

/** Miniatures of what a couple and their guests will see. Pictures, not controls. */
export function BrandPreview({ brand, product }: { brand: PreviewBrand | null; product: string }) {
  const t = useTranslations('studio.preview');
  const mark = brand ? <BrandMark brand={brand} /> : null;
  const credit =
    (brand?.poweredBy ?? true) ? (
      <p className="font-display text-caption text-text-muted">{t('poweredBy', { product })}</p>
    ) : null;
  return (
    <div style={accentStyle(brand?.accentColor ?? null)} className="grid gap-6">
      {brand ? null : <p className="text-small text-text-muted">{t('neutral')}</p>}
      <figure className="min-w-0">
        <figcaption className="mb-2 text-small text-text-muted">{t('cabinet')}</figcaption>
        <div
          aria-hidden="true"
          className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] overflow-hidden rounded-l border border-line-strong bg-bg"
        >
          {/* The real cabinet's menu is the dark tone with a plate on the current item; the same
              classes here, under the accentStyle above, follow the studio colour as it does. */}
          <div className="tone-dark flex flex-col gap-1 border-r border-line p-3 text-caption">
            <p className="mb-2 font-medium">{t('couple')}</p>
            <span className="flex h-7 items-center gap-2 rounded-s bg-plate px-2 font-medium text-plate-text">
              <House size={14} /> {t('home')}
            </span>
            <span className="flex h-7 items-center gap-2 px-2 text-text-secondary">
              <Users size={14} /> {t('guests')}
            </span>
            <div className="mt-6 grid gap-1 border-t border-line pt-3">
              {mark}
              {credit}
            </div>
          </div>
          <div className="grid content-start gap-3 p-4 text-caption">
            <p className="font-display text-display-s">{t('days')}</p>
            <Meter yes={7} total={10} />
            <span className="flex items-center gap-2 text-accent">
              <Check size={14} /> {t('done')}
            </span>
            <span className="w-fit rounded-s bg-accent-soft px-2 py-0.5 text-accent-soft-text">
              {t('badge')}
            </span>
            <span className="w-fit text-accent underline underline-offset-3">{t('link')}</span>
          </div>
        </div>
      </figure>

      <figure className="min-w-0">
        <figcaption className="mb-2 text-small text-text-muted">{t('guestPage')}</figcaption>
        <div aria-hidden="true" className="mat rounded-l border border-line-strong p-4">
          <div className="paper grid justify-items-center gap-2 border border-line px-4 py-6 text-center shadow-lift">
            {mark}
            <Sprig className="my-1 w-20" />
            <p className="font-display text-display-m">{t('couple')}</p>
            <p className="text-caption tracking-[0.18em] text-accent uppercase">{t('date')}</p>
            <span className="mt-2 rounded-m border border-accent px-4 py-2 text-caption text-accent">
              {t('reply')}
            </span>
            {credit}
          </div>
        </div>
      </figure>
    </div>
  );
}

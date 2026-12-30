/**
 * The page under the envelope: the card, the household's programme, the reply and the wedding
 * site. Shared by the guest page and the cabinet's live preview, so what the couple sees while
 * editing is the very markup their guests get.
 */
import type { Locale } from '@wp/config/locales';
import type { GuestSiteDto, SiteEventDto } from '@wp/core/contracts/site';
import type { CSSProperties, ReactNode } from 'react';
import type { SectionLabels } from '@/components/site/labels';
import { SiteSections } from '@/components/site/sections';
import { partnersStyle } from '@/templates/names';
import type { TemplateLook } from '@/templates/scope';
import type { CardData, InvitationTemplate } from '@/templates/types';
import { BrandCredit } from './brand-credit';
import { GuestPrivacy } from './guest-privacy';
import css from './invitation.module.css';
import { Programme } from './programme';
import { noWidow } from './text';
import type { Translate } from './translator';

export interface BodyProps {
  template: InvitationTemplate;
  look: TemplateLook;
  card: CardData;
  locale: Locale;
  fallback: Locale;
  wedding: { publicId: string; date: string; timezone: string };
  pageUrl: string;
  events: readonly SiteEventDto[];
  site: GuestSiteDto | null;
  /** Names of the household; absent for an anonymous visitor. */
  household?: string;
  policyUrl?: string;
  language?: ReactNode;
  /** Answer block of a household, or the hint for a visitor without a link. */
  reply: ReactNode;
  after?: ReactNode;
  calendar?: boolean;
  /** The `invitation` and `site` dictionaries in the page's language. */
  t: Translate;
  st: Translate;
  brandName: string;
  sectionLabels: SectionLabels;
  id?: string;
}

const initial = (name: string) => Array.from(name.trim())[0]?.toLocaleUpperCase() ?? '';

export function InvitationBody(props: BodyProps) {
  const { template, look, card, locale, fallback, wedding, site, t, st } = props;
  const texts = site?.content[locale];
  const names = `${card.partners[0]} ${card.connector} ${card.partners[1]}`;
  // For ornaments drawn in CSS; quotes and backslashes cannot end the string early.
  const monogram = `${initial(card.partners[0])} · ${initial(card.partners[1])}`.replace(
    /["\\]/g,
    '',
  );
  return (
    <div
      className={template.pageClass ? `${css.frame} ${template.pageClass}` : css.frame}
      style={
        {
          '--inv-monogram': `"${monogram}"`,
          ...partnersStyle(card.partners, look.display),
        } as CSSProperties
      }
    >
      <div className={css[template.layout]}>
        {props.language ? <div className={css.language}>{props.language}</div> : null}
        <div className={css.stage} data-part="stage">
          <template.Card data={card} face={look.display} />
        </div>

        <div className={css.details} data-part="details">
          {props.household ? (
            <section className={css.greeting} data-part="greeting">
              <h2>
                {card.single ? null : (
                  <span className={css.label} data-part="label">
                    {t('greetingLabel')}
                  </span>
                )}
                <span className={css.household} data-part="household">
                  {props.household}
                </span>
              </h2>
              <p className={css.lead} data-part="lead">
                {noWidow(texts?.lead || t('lead'))}
              </p>
            </section>
          ) : null}

          <Programme
            events={props.events}
            locale={locale}
            fallback={fallback}
            weddingDate={wedding.date}
            timezone={wedding.timezone}
            publicId={wedding.publicId}
            pageUrl={props.pageUrl}
            partners={card.partners}
            calendar={props.calendar ?? true}
            t={t}
          />

          <div className={css.answer} data-part="answer">
            {props.reply}
          </div>

          {props.household !== undefined ? (
            <div className={css.personal} data-part="personal">
              <GuestPrivacy t={t} policyUrl={props.policyUrl} />
            </div>
          ) : null}

          {site ? (
            <SiteSections site={site} locale={locale} t={st} labels={props.sectionLabels} />
          ) : null}

          {props.after ? (
            <div className={css.personal} data-part="personal">
              {props.after}
            </div>
          ) : null}
          <footer className={css.signature} data-part="signature">
            <p data-part="names">{names}</p>
            <span data-part="date">{card.dateText}</span>
            <BrandCredit
              brand={site?.brand}
              watermark={site?.watermark ?? false}
              product={props.brandName}
              st={st}
            />
          </footer>
        </div>
      </div>
    </div>
  );
}

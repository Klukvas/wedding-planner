/**
 * The page under the envelope: the card, the household's programme, the reply and the wedding
 * site. Shared by the guest page and the cabinet's live preview, so what the couple sees while
 * editing is the very markup their guests get.
 */
import type { Locale } from '@wp/config/locales';
import type { GuestSiteDto, SiteEventDto } from '@wp/core/contracts/site';
import type { ReactNode } from 'react';
import type { SectionLabels } from '@/components/site/labels';
import { SiteSections } from '@/components/site/sections';
import type { TemplateLook } from '@/templates/scope';
import type { CardData, InvitationTemplate } from '@/templates/types';
import css from './invitation.module.css';
import { Programme } from './programme';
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

export function InvitationBody(props: BodyProps) {
  const { template, look, card, locale, fallback, wedding, site, t, st } = props;
  const texts = site?.content[locale];
  const names = `${card.partners[0]} ${card.connector} ${card.partners[1]}`;
  return (
    <div className={css.frame}>
      <div className={template.layout === 'split' ? css.split : css.beside}>
        {props.language ? <div className={css.language}>{props.language}</div> : null}
        <div className={css.stage}>
          <template.Card data={card} face={look.display} />
        </div>

        <div className={css.details}>
          {props.household ? (
            <section className={css.greeting}>
              <h2>
                <span className={css.label}>{t('greetingLabel')}</span>
                <span className={css.household}>{props.household}</span>
              </h2>
              <p className={css.lead}>{texts?.lead || t('lead')}</p>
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

          {props.reply}

          {site ? (
            <SiteSections site={site} locale={locale} t={st} labels={props.sectionLabels} />
          ) : null}

          {props.after}
          <footer className={css.signature}>
            {names}
            <span>{card.dateText}</span>
            {site?.brand ? (
              <span className={css.brand}>{st('brand', { name: site.brand.name })}</span>
            ) : null}
            {site?.watermark ? (
              <a className={css.watermark} href="/" target="_blank" rel="noreferrer">
                {st('watermark', { brand: props.brandName })}
              </a>
            ) : null}
          </footer>
        </div>
      </div>
    </div>
  );
}

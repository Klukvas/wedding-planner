/** The wedding site under the programme, in the couple's chosen order. Guest page and preview. */
import type { Locale } from '@wp/config/locales';
import { LOCALES } from '@wp/config/locales';
import type { GuestSiteDto, InvitationTexts, SectionKey } from '@wp/core/contracts/site';
import { ArrowUpRight, ChevronDown, Images } from 'lucide-react';
import { focusOf } from '@wp/core/site/media';
import type { ReactNode } from 'react';
import { noWidow } from '@/components/invitation/text';
import type { Translate } from '@/components/invitation/translator';
import { Picture } from '@/templates/picture';
import { CopyButton } from './copy-button';
import { Gallery } from './gallery';
import type { SectionLabels } from './labels';
import css from './sections.module.css';

const external = { target: '_blank', rel: 'noreferrer noopener' } as const;

/** The reader's language, else any language the couple did write. */
function textIn<K extends keyof InvitationTexts>(
  content: GuestSiteDto['content'],
  locale: Locale,
  field: K,
): InvitationTexts[K] {
  for (const key of [locale, ...LOCALES]) {
    const value = content[key]?.[field];
    if (value && value.length) return value;
  }
  return undefined;
}

const paragraphs = (text: string) =>
  text
    .split(/\n\s*\n/)
    .filter((part) => part.trim())
    .map((part, i) => (
      <p key={i} className={css.paragraph}>
        {noWidow(part)}
      </p>
    ));

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section
      className={css.section}
      data-part="section"
      data-section={id}
      aria-labelledby={`site-${id}`}
    >
      <h2 id={`site-${id}`} className={css.title} data-part="heading">
        {title}
      </h2>
      <div className={css.body} data-part="body">
        {children}
      </div>
    </section>
  );
}

export function SiteSections({
  site,
  locale,
  t,
  labels,
}: {
  site: GuestSiteDto;
  locale: Locale;
  t: Translate;
  labels: SectionLabels;
}) {
  if (!site.published) return null;
  const text = <K extends keyof InvitationTexts>(field: K) => textIn(site.content, locale, field);

  const render: Record<SectionKey, () => ReactNode> = {
    story: () => {
      const story = text('story');
      if (!story) return null;
      return (
        <Section id="story" title={text('storyTitle') || t('story.title')}>
          {site.media.slots.story ? (
            <Picture
              image={site.media.slots.story}
              sizes="(min-width: 900px) 440px, 92vw"
              className={css.storyPhoto}
              alt={t('story.photo')}
            />
          ) : null}
          {paragraphs(story)}
        </Section>
      );
    },
    dresscode: () => {
      const note = text('dressNote');
      if (!note && site.dressColors.length === 0) return null;
      return (
        <Section id="dresscode" title={t('dresscode.title')}>
          {note ? paragraphs(note) : null}
          {site.dressColors.length ? (
            <ul className={css.swatches} aria-label={t('dresscode.palette')}>
              {site.dressColors.map((color, i) => (
                <li key={`${color}-${i}`} style={{ background: color }}>
                  <span className="sr-only">{color}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </Section>
      );
    },
    travel: () => {
      const transfer = text('transfer');
      const lodging = text('lodging');
      if (!transfer && !lodging) return null;
      return (
        <Section id="travel" title={t('travel.title')}>
          {transfer ? (
            <div className={css.note}>
              <h3>{t('travel.transfer')}</h3>
              {paragraphs(transfer)}
            </div>
          ) : null}
          {lodging ? (
            <div className={css.note}>
              <h3>{t('travel.lodging')}</h3>
              {paragraphs(lodging)}
            </div>
          ) : null}
        </Section>
      );
    },
    faq: () => {
      const faq = text('faq')?.filter((item) => item.question && item.answer);
      if (!faq?.length) return null;
      return (
        <Section id="faq" title={t('faq.title')}>
          <div className={css.faq}>
            {faq.map((item, i) => (
              <details key={i}>
                <summary>
                  <span>{item.question}</span>
                  <ChevronDown size={18} aria-hidden="true" />
                </summary>
                {paragraphs(item.answer)}
              </details>
            ))}
          </div>
        </Section>
      );
    },
    gallery: () => {
      const { gallery } = site.media;
      if (!gallery.length) return null;
      return (
        <Section id="gallery" title={t('gallery.title')}>
          <Gallery
            images={gallery.map((image) => ({ ...image, focus: focusOf(image) }))}
            names={gallery.map(
              (image, i) => image.alt || t('gallery.photo', { n: i + 1, total: gallery.length }),
            )}
            labels={labels}
          />
        </Section>
      );
    },
    album: () =>
      site.photoAlbumUrl ? (
        <Section id="album" title={t('album.title')}>
          <p className={css.paragraph}>{noWidow(t('album.body'))}</p>
          <a className={css.button} href={site.photoAlbumUrl} {...external}>
            <Images size={18} aria-hidden="true" />
            {t('album.open')}
          </a>
        </Section>
      ) : null,
    gift: () => {
      const { gift } = site;
      if (!gift || (!gift.monoJarUrl && !gift.blikPhone && !gift.bank)) return null;
      const rows = gift.bank
        ? ([
            ['recipient', gift.bank.recipient],
            ['iban', gift.bank.iban],
            ['bank', gift.bank.bankName],
            ['purpose', gift.bank.title],
          ] as const)
        : [];
      return (
        <Section id="gift" title={t('gift.title')}>
          {paragraphs(text('giftNote') || t('gift.body'))}
          {gift.monoJarUrl ? (
            <a className={css.button} href={gift.monoJarUrl} {...external}>
              {t('gift.mono')}
              <ArrowUpRight size={18} aria-hidden="true" />
            </a>
          ) : null}
          <dl className={css.details}>
            {gift.blikPhone ? (
              <div>
                <dt>{t('gift.blik')}</dt>
                <dd>
                  <span>{gift.blikPhone}</span>
                  <CopyButton value={gift.blikPhone} what={t('gift.blik')} labels={labels} />
                </dd>
              </div>
            ) : null}
            {rows.map(([key, value]) =>
              value ? (
                <div key={key}>
                  <dt>{t(`gift.${key}`)}</dt>
                  <dd>
                    <span>{value}</span>
                    <CopyButton
                      value={key === 'iban' ? value.replace(/\s/g, '') : value}
                      what={t(`gift.${key}`)}
                      labels={labels}
                    />
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
          <p className={css.fine}>{noWidow(t('gift.direct'))}</p>
        </Section>
      );
    },
  };

  return (
    <>
      {site.sections
        .filter((section) => section.enabled)
        .map((section) => (
          <div key={section.key} className={css.slot}>
            {render[section.key]()}
          </div>
        ))}
    </>
  );
}

import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import type { PublicWeddingDto } from '@wp/core/contracts/rsvp';
import type { GuestSiteDto } from '@wp/core/contracts/site';
import { getTranslations } from 'next-intl/server';
import { sectionLabels } from '@/components/site/labels';
import { TemplateScope, templateLook } from '@/templates/scope';
import type { InvitationTemplate } from '@/templates/types';
import { buildCardData, invitationTranslator, siteTranslator } from './card-data';
import { InvitationBody } from './invitation-body';
import css from './invitation.module.css';
import { LanguageSwitch } from './language-switch';
import { noWidow } from './text';

/** Without a personal link: the wedding-wide card and how to find one's own invitation. */
export async function NeutralPage({
  publicId,
  locale,
  wedding,
  site,
  template,
}: {
  publicId: string;
  locale: Locale;
  wedding: PublicWeddingDto;
  site: GuestSiteDto | null;
  template: InvitationTemplate;
}) {
  const [t, st, c] = await Promise.all([
    invitationTranslator(locale),
    siteTranslator(locale),
    getTranslations({ locale, namespace: 'common' }),
  ]);
  const look = templateLook(template, site?.tokens);
  const card = await buildCardData({
    locale,
    fallback: wedding.defaultLocale,
    wedding,
    events: [],
    content: site?.content,
    addressees: [],
  });
  return (
    <TemplateScope look={look} template={template} className={css.page}>
      <main data-guest lang={locale} className={css.main}>
        <InvitationBody
          template={template}
          look={look}
          card={card}
          locale={locale}
          fallback={wedding.defaultLocale}
          wedding={{ publicId, date: wedding.date, timezone: 'UTC' }}
          pageUrl=""
          events={[]}
          site={site}
          language={
            <LanguageSwitch
              current={locale}
              locales={wedding.locales}
              publicId={publicId}
              label={c('language')}
            />
          }
          reply={<p className={css.lead}>{noWidow(t('neutral.body'))}</p>}
          t={t}
          st={st}
          brandName={getBrand().name}
          sectionLabels={sectionLabels(st)}
        />
      </main>
    </TemplateScope>
  );
}

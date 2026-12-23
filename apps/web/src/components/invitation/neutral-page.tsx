import type { Locale } from '@wp/config/locales';
import type { PublicWeddingDto } from '@wp/core/contracts/rsvp';
import type { GuestSiteDto } from '@wp/core/contracts/site';
import { getTranslations } from 'next-intl/server';
import { TemplateScope, templateLook } from '@/templates/scope';
import type { InvitationTemplate } from '@/templates/types';
import { buildCardData } from './card-data';
import css from './invitation.module.css';
import { LanguageSwitch } from './language-switch';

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
  const t = await getTranslations({ locale, namespace: 'invitation' });
  const c = await getTranslations({ locale, namespace: 'common' });
  const look = templateLook(template, site?.tokens);
  const card = await buildCardData({ locale, fallback: wedding.defaultLocale, wedding, site });
  return (
    <TemplateScope look={look} template={template} className={css.page}>
      <main lang={locale} className={template.layout === 'split' ? css.split : css.beside}>
        <div className={css.language}>
          <LanguageSwitch
            current={locale}
            locales={wedding.locales}
            publicId={publicId}
            label={c('language')}
          />
        </div>
        <div className={css.stage}>
          <template.Card data={card} face={look.display} />
        </div>
        <div className={css.details}>
          <p className={`${css.lead} ${css.center}`}>{t('neutral.body')}</p>
        </div>
      </main>
    </TemplateScope>
  );
}

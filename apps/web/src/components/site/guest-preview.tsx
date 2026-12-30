import type { Locale } from '@wp/config/locales';
import type { SiteEditorDto } from '@wp/core/contracts/site';
import Link from 'next/link';
import { invitationTranslator, siteTranslator } from '@/components/invitation/card-data';
import { Envelope } from '@/components/invitation/envelope';
import { InvitationBody } from '@/components/invitation/invitation-body';
import css from '@/components/invitation/invitation.module.css';
import { longInEnvelope, partnersStyle } from '@/templates/names';
import { dayMonth, nameList } from '@/components/invitation/text';
import { LOCALE_NAMES } from '@/lib/locales';
import { privacyPolicyUrl } from '@/lib/server/legal-documents';
import { getTemplate } from '@/templates/registry';
import { TemplateScope, templateLook } from '@/templates/scope';
import { previewCard, previewSite } from './editor/preview-model';
import { sectionLabels } from './labels';
import { PreviewDialog } from './preview-dialog';

const initial = (name: string) => (Array.from(name.trim())[0] ?? '').toLocaleUpperCase();

/** The whole page as a guest gets it, built from what is saved now. Nothing is sent. */
export async function GuestPreview({
  view,
  locale,
  brandName,
  base,
  labels,
}: {
  view: SiteEditorDto;
  locale: Locale;
  brandName: string;
  base: string;
  labels: { title: string; back: string; language: string };
}) {
  const [t, st, policyUrl] = await Promise.all([
    invitationTranslator(locale),
    siteTranslator(locale),
    privacyPolicyUrl(locale),
  ]);
  const template = getTemplate(view.templateKey);
  const site = previewSite(view);
  const look = templateLook(template, site.tokens);
  const { wedding } = view;

  return (
    <PreviewDialog label={labels.title} back={base}>
      <TemplateScope look={look} template={template} className={css.page}>
        <div
          id="invitation"
          lang={locale}
          className={css.main}
          data-long-names={longInEnvelope(wedding.partner1Name, wedding.partner2Name)}
          style={partnersStyle([wedding.partner1Name, wedding.partner2Name], look.display)}
        >
          <span id="start" className={css.start} />
          {view.envelopeEnabled ? (
            <Envelope
              preview
              householdPublicId="preview"
              initials={[initial(wedding.partner1Name), initial(wedding.partner2Name)]}
              names={t('names', { first: wedding.partner1Name, second: wedding.partner2Name })}
              labels={{ open: t('envelope.open'), skip: t('envelope.skip') }}
            />
          ) : null}
          <InvitationBody
            template={template}
            look={look}
            card={previewCard(view, locale, t)}
            locale={locale}
            fallback={wedding.defaultLocale}
            wedding={wedding}
            pageUrl=""
            events={view.events}
            site={site}
            policyUrl={policyUrl}
            household={
              view.sampleGuests.length ? nameList(view.sampleGuests, locale) : t('card.guests')
            }
            language={
              wedding.locales.length > 1 ? (
                <nav aria-label={labels.language} className="flex justify-center gap-1">
                  {wedding.locales.map((value) => (
                    <Link
                      key={value}
                      href={`${base}/preview?lang=${value}`}
                      replace
                      lang={value}
                      aria-current={value === locale ? 'true' : undefined}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-m px-2 text-small aria-[current=true]:underline"
                    >
                      {LOCALE_NAMES[value].short}
                    </Link>
                  ))}
                </nav>
              ) : null
            }
            reply={
              <section className={css.reply}>
                <span className={css.primary}>{t('reply.cta')}</span>
                {wedding.deadline ? (
                  <p className={css.deadline}>
                    {t('reply.deadline', { date: dayMonth(wedding.deadline, locale) })}
                  </p>
                ) : null}
              </section>
            }
            calendar={false}
            t={t}
            st={st}
            brandName={brandName}
            sectionLabels={sectionLabels(st)}
          />
        </div>
      </TemplateScope>
      <Link
        href={base}
        className="fixed top-[env(safe-area-inset-top)] left-2 z-50 inline-flex min-h-11 items-center rounded-full border border-line-strong bg-surface px-4 text-small font-medium text-text shadow-lift lg:top-auto lg:bottom-4 lg:left-4"
      >
        {labels.back}
      </Link>
    </PreviewDialog>
  );
}

import { isDarkPaper } from '@wp/core/site/color';
import { redirect } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { eventTitle } from '@/components/invitation/event-details';
import { GuestCredit } from '@/components/invitation/guest-credit';
import { guestLocale, loadGuest, siteOf } from '@/components/invitation/guest-data';
import { LanguageSwitch } from '@/components/invitation/language-switch';
import { StatusView } from '@/components/invitation/status-view';
import paper from '@/components/rsvp/paper.module.css';
import { RsvpForm } from '@/components/rsvp/rsvp-form';
import { longDate } from '@/lib/format';
import { partnersStyle } from '@/templates/names';
import { getTemplate } from '@/templates/registry';
import { sheetStyle, templateLook, TemplateScope } from '@/templates/scope';

export default async function RsvpPage({ params }: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await params;
  const load = await loadGuest(publicId);
  if (load.state === 'anonymous') redirect(`/g/${publicId}`);
  if (load.state === 'revoked') return <StatusView reason="revoked" />;

  const { view } = load;
  const { wedding } = view;
  const locale = await guestLocale({ ...wedding, preferred: view.locale });
  if (load.state === 'closed') {
    return (
      <StatusView reason="closed" locale={locale}>
        <GuestCredit view={view} locale={locale} />
      </StatusView>
    );
  }

  const [all, t, c] = await Promise.all([
    getMessages({ locale }),
    getTranslations({ locale, namespace: 'invitation' }),
    getTranslations({ locale, namespace: 'common' }),
  ]);
  const messages = { common: all.common, errors: all.errors, rsvp: all.rsvp };
  const site = siteOf(view);
  const template = getTemplate(site?.templateKey);
  const look = templateLook(template, site?.tokens);

  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <TemplateScope look={look} template={template} className={paper.ground}>
        <main
          lang={locale}
          className={paper.sheet}
          style={sheetStyle(look.tokens)}
          data-dark={isDarkPaper(look.tokens.paper) || undefined}
        >
          <RsvpForm
            initial={view}
            locale={locale}
            titles={view.events.map((event) => [
              event.id,
              eventTitle(event, locale, wedding.defaultLocale, t),
            ])}
            header={
              <header className="px-5 pt-[env(safe-area-inset-top)] pb-6 text-center">
                <div className="flex min-h-11 justify-end">
                  <LanguageSwitch
                    current={locale}
                    locales={wedding.locales}
                    publicId={publicId}
                    back="rsvp"
                    label={c('language')}
                  />
                </div>
                <div
                  className="@container"
                  style={partnersStyle([wedding.partner1Name, wedding.partner2Name], look.display)}
                >
                  <p
                    className={`${paper.names} text-display-m text-balance wrap-anywhere`}
                    // Smaller where a surname would not fit its line.
                    style={{
                      fontSize: 'min(var(--text-display-m), calc(100cqi / var(--partners-em)))',
                    }}
                  >
                    <span className="inline-block">{wedding.partner1Name}</span>{' '}
                    <em className="text-[0.7em] text-text-muted">{t('card.connector')}</em>{' '}
                    <span className="inline-block">{wedding.partner2Name}</span>
                  </p>
                </div>
                <p className="mt-1 text-caption tracking-[0.14em] text-text-muted uppercase">
                  {longDate(wedding.date, locale)}
                </p>
                <hr className="mx-2 mt-6 border-line-strong" />
              </header>
            }
            personalLinkLabels={{
              title: t('personal.title'),
              body: t('personal.body'),
              warning: t('personal.warning'),
              copy: t('personal.copy'),
              copied: t('personal.copied'),
              manual: t('personal.manual'),
              failed: t('personal.failed'),
            }}
          />
          <GuestCredit view={view} locale={locale} />
        </main>
      </TemplateScope>
    </NextIntlClientProvider>
  );
}

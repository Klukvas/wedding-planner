import { getBrand } from '@wp/config/brand';
import { webOrigin } from '@wp/config/runtime';
import type { Locale } from '@wp/config/locales';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import type { GuestSiteDto } from '@wp/core/contracts/site';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { summarize } from '@/components/rsvp/summary';
import { sectionLabels } from '@/components/site/labels';
import { privacyPolicyUrl } from '@/lib/server/legal-documents';
import { TemplateScope, templateLook } from '@/templates/scope';
import type { CardData, InvitationTemplate } from '@/templates/types';
import { invitationTranslator, siteTranslator } from './card-data';
import { Envelope } from './envelope';
import { eventTitle } from './event-details';
import { InvitationBody } from './invitation-body';
import css from './invitation.module.css';
import { LanguageSwitch } from './language-switch';
import { OpenedBeacon } from './opened-beacon';
import { PersonalLink } from './personal-link';
import { SummaryList } from './summary-list';
import { longInEnvelope, partnersStyle } from '@/templates/names';
import { dayMonth, nameList, noWidow, shortNames } from './text';

const initial = (name: string) => (Array.from(name.trim())[0] ?? '').toLocaleUpperCase();

export async function InvitationPage({
  view,
  locale,
  template,
  site,
  card,
  envelope,
}: {
  view: GuestViewDto;
  locale: Locale;
  template: InvitationTemplate;
  site: GuestSiteDto | null;
  card: CardData;
  /** False once this household has opened it on this device. */
  envelope: boolean;
}) {
  const [t, st, r, c, policyUrl] = await Promise.all([
    invitationTranslator(locale),
    siteTranslator(locale),
    getTranslations({ locale, namespace: 'rsvp' }),
    getTranslations({ locale, namespace: 'common' }),
    privacyPolicyUrl(locale),
  ]);
  const { wedding } = view;
  const fallback = wedding.defaultLocale;
  const look = templateLook(template, site?.tokens);
  const names = shortNames(view.guests);
  const household = nameList(
    view.guests.map((guest) => names.get(guest.id)!),
    locale,
  );
  const open = view.answers === 'open';
  const replied = view.respondedAt !== null;
  const titles = new Map(view.events.map((e) => [e.id, eventTitle(e, locale, fallback, t)]));
  const summary = summarize(
    view.events.map((e) => e.id),
    view.guests,
  );
  const contact = site?.content[locale]?.contactLine;
  const rsvpHref = `/g/${view.publicId}/rsvp`;

  const reply = (
    <section className={css.reply} aria-labelledby="reply-title">
      <h2 id="reply-title" className={replied || !open ? undefined : 'sr-only'}>
        {!open ? t('reply.closedTitle') : replied ? t('reply.received') : r('title')}
      </h2>
      {replied ? (
        <SummaryList
          className={css.summary}
          events={summary.events}
          titles={titles}
          locale={locale}
          labels={{
            attending: (count, list) =>
              r(count === 1 ? 'summary.attendingOne' : 'summary.attendingMany', { names: list }),
            declined: (count, list) =>
              r(count === 1 ? 'summary.declinedOne' : 'summary.declinedMany', { names: list }),
            pending: (list) => r('summary.pending', { names: list }),
          }}
        />
      ) : null}
      {open && view.events.length > 0 ? (
        <>
          <Link href={rsvpHref} className={replied ? css.secondary : css.primary}>
            {replied
              ? t('reply.change')
              : view.guests.length > 1
                ? t('reply.cta')
                : t('reply.ctaOne')}
          </Link>
          {view.deadline ? (
            <p className={css.deadline}>
              {t(replied ? 'reply.changeUntil' : 'reply.deadline', {
                date: dayMonth(view.deadline, locale),
              })}
            </p>
          ) : null}
        </>
      ) : null}
      {!open ? (
        <>
          <p>{noWidow(contact || t('reply.closedBody'))}</p>
          {view.guests.some((g) => g.hasDietary) ? (
            // Withdrawing consent must stay possible after the deadline.
            <Link href={rsvpHref} className={css.secondary}>
              {r('dietary.withdraw')}
            </Link>
          ) : null}
        </>
      ) : null}
    </section>
  );

  return (
    <TemplateScope look={look} template={template} className={css.page}>
      <main
        id="invitation"
        tabIndex={-1}
        lang={locale}
        className={css.main}
        data-long-names={longInEnvelope(wedding.partner1Name, wedding.partner2Name)}
        style={partnersStyle([wedding.partner1Name, wedding.partner2Name], look.display)}
      >
        <span id="start" className={css.start} />
        {envelope && (site?.envelope ?? true) ? (
          <Envelope
            householdPublicId={view.householdPublicId}
            initials={[initial(wedding.partner1Name), initial(wedding.partner2Name)]}
            names={t('names', { first: wedding.partner1Name, second: wedding.partner2Name })}
            labels={{ open: t('envelope.open'), skip: t('envelope.skip') }}
          />
        ) : null}
        <OpenedBeacon publicId={view.publicId} householdPublicId={view.householdPublicId} />
        <InvitationBody
          template={template}
          look={look}
          card={card}
          locale={locale}
          fallback={fallback}
          wedding={{ publicId: view.publicId, date: wedding.date, timezone: wedding.timezone }}
          pageUrl={`${webOrigin()}/g/${view.publicId}`}
          events={view.events}
          site={site}
          household={household}
          policyUrl={policyUrl}
          language={
            <LanguageSwitch
              current={locale}
              locales={wedding.locales}
              publicId={view.publicId}
              label={c('language')}
            />
          }
          reply={reply}
          after={
            <PersonalLink
              publicId={view.publicId}
              labels={{
                title: t('personal.title'),
                body: noWidow(t('personal.body')),
                warning: noWidow(t('personal.warning')),
                copy: t('personal.copy'),
                copied: t('personal.copied'),
                manual: t('personal.manual'),
                failed: t('personal.failed'),
              }}
            />
          }
          t={t}
          st={st}
          brandName={getBrand().name}
          sectionLabels={sectionLabels(st)}
        />
      </main>
    </TemplateScope>
  );
}

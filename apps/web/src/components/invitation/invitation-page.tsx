import { webOrigin } from '@wp/config/runtime';
import type { Locale } from '@wp/config/locales';
import type { GuestSiteDto } from '@wp/core/contracts/site';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { summarize } from '@/components/rsvp/summary';
import { longDate } from '@/lib/format';
import { TemplateScope, templateLook } from '@/templates/scope';
import type { CardData, InvitationTemplate } from '@/templates/types';
import { Envelope } from './envelope';
import { eventTitle } from './event-details';
import css from './invitation.module.css';
import { LanguageSwitch } from './language-switch';
import { OpenedBeacon } from './opened-beacon';
import { PersonalLink } from './personal-link';
import { Programme } from './programme';
import { SummaryList } from './summary-list';
import { dayMonth, nameList, shortNames } from './text';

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
  const t = await getTranslations({ locale, namespace: 'invitation' });
  const r = await getTranslations({ locale, namespace: 'rsvp' });
  const c = await getTranslations({ locale, namespace: 'common' });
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

  return (
    <TemplateScope look={look} template={template} className={css.page}>
      <main
        id="invitation"
        tabIndex={-1}
        lang={locale}
        className={template.layout === 'split' ? css.split : css.beside}
      >
        <span id="start" className={css.start} />
        {envelope ? (
          <Envelope
            householdPublicId={view.householdPublicId}
            initials={[initial(wedding.partner1Name), initial(wedding.partner2Name)]}
            names={t('names', { first: wedding.partner1Name, second: wedding.partner2Name })}
            labels={{
              open: t('envelope.open'),
              skip: t('envelope.skip'),
            }}
          />
        ) : null}
        <OpenedBeacon publicId={view.publicId} householdPublicId={view.householdPublicId} />
        <div className={css.language}>
          <LanguageSwitch
            current={locale}
            locales={wedding.locales}
            publicId={view.publicId}
            label={c('language')}
          />
        </div>
        <div className={css.stage}>
          <template.Card data={card} face={look.display} />
        </div>

        <div className={css.details}>
          <section className={css.greeting}>
            <h2>
              <span className={css.label}>{t('greetingLabel')}</span>
              <span className={css.household}>{household}</span>
            </h2>
            <p className={css.lead}>{site?.content[locale]?.lead || t('lead')}</p>
          </section>

          <Programme
            events={view.events}
            locale={locale}
            fallback={fallback}
            weddingDate={wedding.date}
            timezone={wedding.timezone}
            publicId={view.publicId}
            pageUrl={`${webOrigin()}/g/${view.publicId}`}
            partners={card.partners}
          />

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
                    r(count === 1 ? 'summary.attendingOne' : 'summary.attendingMany', {
                      names: list,
                    }),
                  declined: (count, list) =>
                    r(count === 1 ? 'summary.declinedOne' : 'summary.declinedMany', {
                      names: list,
                    }),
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
                <p>{contact || t('reply.closedBody')}</p>
                {view.guests.some((g) => g.hasDietary) ? (
                  // Withdrawing consent must stay possible after the deadline.
                  <Link href={rsvpHref} className={css.secondary}>
                    {r('dietary.withdraw')}
                  </Link>
                ) : null}
              </>
            ) : null}
          </section>

          <PersonalLink
            publicId={view.publicId}
            labels={{
              title: t('personal.title'),
              body: t('personal.body'),
              warning: t('personal.warning'),
              copy: t('personal.copy'),
              copied: t('personal.copied'),
              manual: t('personal.manual'),
              failed: t('personal.failed'),
            }}
          />
          <p className={css.signature}>
            {t('names', { first: wedding.partner1Name, second: wedding.partner2Name })}
            <span>{longDate(wedding.date, locale)}</span>
          </p>
        </div>
      </main>
    </TemplateScope>
  );
}

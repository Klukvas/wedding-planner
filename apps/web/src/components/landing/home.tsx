/** The sections of the home page, in order. The product is shown by itself: real screens and cards. */
import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import { CORE_TEMPLATES, TEMPLATE_KEYS } from '@wp/core/contracts/site';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ResponseStatus } from '@/components/ui/badge';
import { ButtonLink } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { sales } from '@/lib/server/sales';
import { HallDrawing, HallLegend, type HallWords } from './hall-drawing';
import css from './landing.module.css';
import { H2, Lead, Section, TermList, type Term } from './parts';
import { Play } from './play';
import { sampleCard, SampleCard } from './sample-card';
import { Screen, type Shot } from './screen';
import { SHOTS } from './shots';
import { Slider } from './slider';
import { features, freeLabel, pagePath, plan, priceLabel } from './site';

const words = (locale: Locale) => getTranslations({ locale, namespace: 'landing' });

export async function Hero({ locale }: { locale: Locale }) {
  const [t, names, card] = await Promise.all([
    words(locale),
    getTranslations({ locale, namespace: 'invitation.templates' }),
    sampleCard(locale),
  ]);
  const template = names('olive');
  return (
    <section aria-labelledby="hero-title" className="overflow-hidden">
      <div
        className={cx(
          css.wrap,
          'grid items-center gap-12 py-10 md:py-16 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]',
        )}
      >
        <div>
          <h1
            id="hero-title"
            className="font-display text-marketing-h1-mobile md:text-marketing-h1"
          >
            {t('title')}
          </h1>
          <Lead className="mt-5 max-w-md">{t('hero.lead')}</Lead>
          <div className="mt-8 grid gap-2 md:flex md:flex-wrap md:items-center md:gap-4">
            <ButtonLink href="/register" variant="primary" size="lg">
              {t('start')}
            </ButtonLink>
            <a
              href="#invitations"
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-m px-3 text-body-touch font-medium text-text-secondary hover:bg-surface-sunken"
            >
              {t('hero.seeInvitations')}
              <ArrowRight size={16} aria-hidden="true" />
            </a>
          </div>
          <p className="mt-4 text-small text-text-muted">{t('hero.fine')}</p>
        </div>

        <figure className="min-w-0">
          <div className={cx(css.stage, 'pb-7')}>
            <SampleCard
              data={card}
              label={t('templates.preview', { name: template })}
              className={css.heroCard}
            />
            <Screen
              shot={SHOTS[locale].rsvp}
              alt={t('hero.replyAlt')}
              frame="phone"
              className={css.heroPhone}
            />
          </div>
          <figcaption className="mt-4 text-center text-caption text-text-muted">
            {t('hero.sample', { template })}
          </figcaption>
        </figure>
      </div>
    </section>
  );
}

const Card = ({ shot, alt, name }: { shot: Shot; alt: string; name: string }) => (
  <li>
    <figure>
      <Screen shot={shot} alt={alt} frame="card" />
      <figcaption className="mt-3 font-display text-display-s">{name}</figcaption>
    </figure>
  </li>
);

export async function Invitations({ locale }: { locale: Locale }) {
  const [t, names] = await Promise.all([
    words(locale),
    getTranslations({ locale, namespace: 'invitation.templates' }),
  ]);
  const keys = features().allTemplates ? TEMPLATE_KEYS : CORE_TEMPLATES;
  return (
    <section
      id="invitations"
      aria-labelledby="invitations-title"
      className="border-t border-line-strong py-14 md:py-22"
    >
      <div className={css.wrap}>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-20">
          <H2 id="invitations-title">{t('templates.title')}</H2>
          <div>
            <Lead>{t('templates.lead')}</Lead>
            {features().aiAssistant ? (
              <p className="mt-3 text-body-touch text-text-secondary">{t('templates.assistant')}</p>
            ) : null}
            <ButtonLink href="/register" variant="secondary" size="lg" className="mt-5">
              {t('templates.create')}
            </ButtonLink>
          </div>
        </div>
      </div>
      <div className="mt-10">
        <Slider
          id="invitation-cards"
          label={t('templates.list')}
          prev={t('templates.prev')}
          next={t('templates.next')}
        >
          {keys.map((key) => (
            <Card
              key={key}
              shot={SHOTS[locale].cards[key]}
              alt={t('templates.preview', { name: names(key) })}
              name={names(key)}
            />
          ))}
        </Slider>
      </div>
    </section>
  );
}

type Words = Awaited<ReturnType<typeof words>>;

/** The couple comes from the sample invitation, so the card and the hall tell one story. */
const hallWords = (t: Words): HallWords => ({
  stage: t('hall.drawing.stage'),
  danceFloor: t('hall.drawing.danceFloor'),
  family: t('hall.drawing.family'),
  couple: [t('sample.first'), t('sample.second')],
  people: [
    t('hall.drawing.people.one'),
    t('hall.drawing.people.two'),
    t('hall.drawing.people.three'),
    t('hall.drawing.people.four'),
  ],
});

export async function Hall({ locale }: { locale: Locale }) {
  const t = await words(locale);
  const { plans, full } = await sales();
  const paid = plan('couple_free', plans).features.seatingRules
    ? undefined
    : t(full ? 'can.full' : 'can.unavailable');
  const points: Term[] = [
    { key: 'family', term: t('hall.points.family.term'), text: t('hall.points.family.text') },
    {
      key: 'rules',
      term: t('hall.points.rules.term'),
      text: t('hall.points.rules.text'),
      mark: paid,
    },
    ...(features().planVersions
      ? [
          {
            key: 'versions',
            term: t('hall.points.versions.term'),
            text: t('hall.points.versions.text'),
          },
        ]
      : []),
  ];
  return (
    <Section tone="sunken" labelledBy="hall-title">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-20">
        <H2 id="hall-title">{t('hall.title')}</H2>
        <Lead>{t('hall.lead')}</Lead>
      </div>
      <figure className="mx-auto mt-10 max-w-240">
        <Play
          labels={{
            pause: t('hall.drawing.pause'),
            resume: t('hall.drawing.resume'),
            replay: t('hall.drawing.replay'),
          }}
          aside={<HallLegend taken={t('hall.drawing.taken')} free={t('hall.drawing.free')} />}
        >
          <HallDrawing locale={locale} words={hallWords(t)} />
        </Play>
        <figcaption className="sr-only">{t('hall.drawing.description')}</figcaption>
      </figure>
      <TermList items={points} className="mt-10" />
    </Section>
  );
}

/** One household's answer arriving, the way it lands in the guest list. */
function Reply({
  family,
  detail,
  waiting,
  yes,
}: Record<'family' | 'detail' | 'waiting' | 'yes', string>) {
  return (
    <Play className="mt-8 max-w-md">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-y border-line-strong py-3">
        <span className="text-body-touch font-medium">{family}</span>
        <span className="flex items-center gap-3">
          <span className={css.reply}>
            <span className={css.waiting} aria-hidden="true">
              <ResponseStatus state="waiting" label={waiting} />
            </span>
            <span className={css.answer}>
              <ResponseStatus state="yes" label={yes} />
            </span>
          </span>
          <span className="text-small text-text-muted tabular-nums">{detail}</span>
        </span>
      </div>
      <span data-clock="" className={css.replyClock} aria-hidden="true" />
    </Play>
  );
}

export async function Guests({ locale }: { locale: Locale }) {
  const [t, state] = await Promise.all([
    words(locale),
    getTranslations({ locale, namespace: 'common.response' }),
  ]);
  const shots = SHOTS[locale];
  return (
    <Section labelledBy="guests-title">
      <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
        <div>
          <H2 id="guests-title">{t('guests.title')}</H2>
          <Lead className="mt-5 max-w-md">{t('guests.lead')}</Lead>
          <Reply
            family={t('guests.reply.family')}
            detail={t('guests.reply.detail')}
            waiting={state('waiting')}
            yes={state('yes')}
          />
        </div>
        <figure className="min-w-0">
          <Screen
            shot={shots.guests}
            phone={shots.guestsPhone}
            alt={t('guests.alt')}
            frame="art"
            className="mx-auto max-md:max-w-80"
          />
          <figcaption className="mt-3 text-caption text-text-muted max-md:text-center">
            {t('guests.caption')}
          </figcaption>
        </figure>
      </div>
    </Section>
  );
}

export async function PricingTeaser({ locale }: { locale: Locale }) {
  const t = await getTranslations({ locale, namespace: 'landing.pricing' });
  const { plans: sold, state } = await sales();
  const full = priceLabel(locale, 'couple_full', 'once', sold);
  const start = priceLabel(locale, 'studio_start', 'month', sold);
  const unavailable = t(state === 'off' ? 'notForSale' : 'noPrice');
  const rows = [
    {
      key: 'free',
      name: t('free'),
      text: t('freeText', {
        tables: plan('couple_free', sold).limits.maxTables ?? 0,
        guests: LIMITS.maxGuestsPerWedding,
      }),
      price: state === 'down' ? null : freeLabel(locale),
    },
    {
      key: 'full',
      name: t('full'),
      text: full ? t('fullText') : unavailable,
      price: full,
    },
    {
      key: 'studio',
      name: t('studio'),
      text: start ? t('studioText') : unavailable,
      price: start ? t('from', { price: start }) : null,
    },
  ];
  return (
    <Section labelledBy="pricing-title">
      <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-20">
        <div>
          <H2 id="pricing-title">{t('title')}</H2>
          <p className="mt-4">
            <Link
              href={pagePath(locale, 'pricing')}
              className="inline-flex min-h-11 items-center gap-2 rounded-xs text-body-touch text-accent underline decoration-accent/40 underline-offset-3 hover:decoration-accent"
            >
              {t('all')}
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </p>
        </div>
        <dl className="border-t border-line-strong">
          {rows.map((row) => (
            <div
              key={row.key}
              className={cx(
                'border-b border-line-strong py-5',
                row.price ? 'flex items-baseline justify-between gap-4' : 'grid gap-1',
              )}
            >
              <dt className="min-w-0">
                <span className="font-display text-display-s">{row.name}</span>
                {row.price ? (
                  <span className="mt-1 block text-small text-text-secondary">{row.text}</span>
                ) : null}
              </dt>
              {row.price ? (
                <dd className="shrink-0 font-display text-display-m whitespace-nowrap lining-nums md:text-display-l">
                  {row.price}
                </dd>
              ) : (
                <dd className="min-w-0 text-small text-text-secondary">{row.text}</dd>
              )}
            </div>
          ))}
        </dl>
      </div>
    </Section>
  );
}

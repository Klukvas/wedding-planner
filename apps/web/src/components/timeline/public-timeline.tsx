'use client';

import type { Locale } from '@wp/config/locales';
import type { PublicRoleTimelineDto, TimelineEventDto } from '@wp/core/contracts/timeline';
import { zoneCaption } from '@wp/core/print';
import { useLocale, useTranslations } from 'next-intl';
import { eventName } from '@/components/events/event-text';
import { LanguageLinks } from '@/components/finder/language-links';
import { PublicBrand } from '@/components/site/public-brand';
import { longDate } from '@/lib/format';
import { PublicAddresses } from './public-addresses';
import { PublicContacts } from './public-contacts';
import { PrintPlan, PublicPlan } from './public-plan';

type EventSummary = Pick<TimelineEventDto, 'kind' | 'title' | 'date'>;

export function PublicTimeline({
  view,
  brandName,
  onLanguage,
}: {
  view: PublicRoleTimelineDto;
  brandName: string;
  onLanguage?: (locale: Locale) => void;
}) {
  const locale = useLocale() as Locale;
  const t = useTranslations('timeline');
  const kinds = useTranslations('events.kind');
  const { brand, events, addresses, contacts } = view;
  const name = (event: EventSummary) =>
    eventName(event, locale, (kind) => kinds(kind as Parameters<typeof kinds>[0]));
  const describe = (event: EventSummary) => `${name(event)} · ${longDate(event.date, locale)}`;
  const sections = [
    ...(events ? [['schedule', t('schedule')] as const] : []),
    ...(contacts ? [['contacts', t('contacts.title')] as const] : []),
    ...(addresses ? [['addresses', t('public.addresses')] as const] : []),
  ];
  const Container = onLanguage ? 'article' : 'main';
  return (
    <Container
      lang={locale}
      className="mx-auto grid max-w-2xl grid-cols-1 gap-6 px-4 py-6 wrap-anywhere"
    >
      <header>
        {brand.source === 'studio' || view.locales.length > 1 ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            {brand.source === 'studio' ? <PublicBrand brand={brand} /> : <span />}
            <div className="print:hidden">
              {onLanguage && view.locales.length > 1 ? (
                <nav aria-label={t('public.language')} className="flex gap-1">
                  {view.locales.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      lang={lang}
                      aria-pressed={lang === locale}
                      className="size-11 rounded-m text-small text-text-muted uppercase aria-pressed:bg-surface-sunken aria-pressed:font-medium aria-pressed:text-text"
                      onClick={() => onLanguage(lang)}
                    >
                      {lang}
                    </button>
                  ))}
                </nav>
              ) : (
                <LanguageLinks
                  locales={view.locales}
                  current={locale}
                  label={t('public.language')}
                />
              )}
            </div>
          </div>
        ) : null}
        <p className="font-display text-display-s">
          {t('public.couple', { first: view.partner1Name, second: view.partner2Name })}
        </p>
        <h1 className="font-display text-display-l text-balance">
          {t(`public.headings.${view.role}`)}
        </h1>
        {sections.length > 1 ? (
          <nav
            aria-label={t('public.sections')}
            className="mt-3 flex flex-wrap gap-x-4 border-y border-line print:hidden"
          >
            {sections.map(([id, title]) => (
              <a
                key={id}
                href={`#${id}`}
                className="inline-flex min-h-11 min-w-11 items-center text-small font-medium text-link underline decoration-link/40 underline-offset-4 hover:decoration-link"
              >
                {title}
              </a>
            ))}
          </nav>
        ) : null}
      </header>
      {events ? (
        <section id="schedule" aria-label={t('schedule')} className="scroll-mt-4">
          <PublicPlan
            print={false}
            events={events.map((event) => ({
              name: name(event),
              date: longDate(event.date, locale),
              zone: zoneCaption(event.zone.timezone, locale, event.zone.label),
              offsetMinutes: event.zone.offsetMinutes,
              items: event.items,
            }))}
          />
        </section>
      ) : null}
      {contacts ? <PublicContacts contacts={contacts} describe={describe} /> : null}
      {addresses ? <PublicAddresses addresses={addresses} describe={describe} /> : null}
      {!onLanguage ? <PrintPlan /> : null}
      {brand.poweredBy ? (
        <p className="pt-6 text-center text-caption text-text-muted print:hidden">
          {t('public.poweredBy', { name: brandName })}
        </p>
      ) : null}
    </Container>
  );
}

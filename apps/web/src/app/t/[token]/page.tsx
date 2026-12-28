import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import type { PublicTimelineDto } from '@wp/core/contracts/timeline';
import { zoneCaption } from '@wp/core/print';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { cache } from 'react';
import { BrandTheme } from '@/components/access/brand-theme';
import { eventName } from '@/components/events/event-text';
import { LanguageLinks } from '@/components/finder/language-links';
import { brandedTitle, PublicBrand } from '@/components/site/public-brand';
import { PublicPlan } from '@/components/timeline/public-plan';
import { PublicTimeline } from '@/components/timeline/public-timeline';
import { timelineMessages } from '@/i18n/timeline-messages';
import { longDate } from '@/lib/format';
import { ApiError, apiGet } from '@/lib/server/api';

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
};

/** Read once per request: the endpoint is rate limited. */
const load = cache(
  async (token: string): Promise<PublicTimelineDto | 'revoked' | 'closed' | 'busy'> => {
    try {
      return await apiGet<PublicTimelineDto>(
        `/public/timeline-shares/${encodeURIComponent(token)}`,
      );
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.status === 404 || error.status === 400) notFound();
      if (error.status === 410) return error.code === 'link_revoked' ? 'revoked' : 'closed';
      if (error.status === 429) return 'busy';
      throw error;
    }
  },
);

/** The language asked for if the wedding has it, else the wedding's own. */
async function planLocale(
  plan: PublicTimelineDto,
  searchParams: Props['searchParams'],
): Promise<Locale> {
  const asked = [(await searchParams).lang, await getLocale()];
  const found = asked.find((value) => plan.locales.includes(value as Locale));
  return (found as Locale | undefined) ?? plan.defaultLocale;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const plan = await load((await params).token);
  const locale = typeof plan === 'string' ? undefined : await planLocale(plan, searchParams);
  const t = await getTranslations({
    locale: locale ?? (await getLocale()),
    namespace: 'timeline.public',
  });
  const title =
    typeof plan === 'string' ? t('metaTitle') : brandedTitle(t('metaTitle'), plan.brand);
  return { title, robots: { index: false, follow: false } };
}

export default async function SharedTimelinePage({ params, searchParams }: Props) {
  const plan = await load((await params).token);
  if (typeof plan === 'string') {
    const t = await getTranslations('timeline.public');
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-12 text-center">
        <h1 className="font-display text-display-l">{t(`${plan}Title`)}</h1>
        <p className="mt-3 text-body-touch text-text-secondary">{t(`${plan}Body`)}</p>
      </main>
    );
  }
  const locale = await planLocale(plan, searchParams);
  if ('role' in plan) {
    return (
      <BrandTheme accent={plan.brand.accentColor}>
        <NextIntlClientProvider locale={locale} messages={await timelineMessages(locale)}>
          <PublicTimeline view={plan} brandName={plan.brand.poweredBy ? getBrand().name : ''} />
        </NextIntlClientProvider>
      </BrandTheme>
    );
  }
  const [t, kinds, messages] = await Promise.all([
    getTranslations({ locale, namespace: 'timeline.public' }),
    getTranslations({ locale, namespace: 'events.kind' }),
    getMessages({ locale }),
  ]);
  const { brand } = plan;
  return (
    <BrandTheme accent={brand.accentColor}>
      <main lang={locale} className="mx-auto grid max-w-2xl grid-cols-1 gap-6 px-4 py-6">
        <header>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            {brand.source === 'studio' ? <PublicBrand brand={brand} /> : <span />}
            <div className="print:hidden">
              <LanguageLinks locales={plan.locales} current={locale} label={t('language')} />
            </div>
          </div>
          <p className="font-display text-display-s break-words">
            {t('couple', { first: plan.partner1Name, second: plan.partner2Name })}
          </p>
          <h1 className="font-display text-display-l">{t('heading')}</h1>
        </header>
        <NextIntlClientProvider
          locale={locale}
          messages={{
            common: messages.common,
            errors: messages.errors,
            timeline: messages.timeline,
          }}
        >
          <PublicPlan
            events={plan.events.map((event) => ({
              name: eventName(
                { kind: event.kind as Parameters<typeof kinds>[0], title: event.title },
                locale,
                (kind) => kinds(kind),
              ),
              date: longDate(event.date, locale),
              zone: zoneCaption(event.zone.timezone, locale, event.zone.label),
              offsetMinutes: event.zone.offsetMinutes,
              items: event.items,
            }))}
          />
        </NextIntlClientProvider>
        {brand.poweredBy ? (
          <p className="pt-6 text-center text-caption text-text-muted print:hidden">
            {t('poweredBy', { name: getBrand().name })}
          </p>
        ) : null}
      </main>
    </BrandTheme>
  );
}

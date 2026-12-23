import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import { LIMITS } from '@wp/config/limits';
import type { FinderInfoDto } from '@wp/core/contracts/finder';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';
import { cache } from 'react';
import { BrandTheme } from '@/components/access/brand-theme';
import { FinderSearch } from '@/components/finder/finder-search';
import { LanguageLinks } from '@/components/finder/language-links';
import { brandedTitle, PublicBrand } from '@/components/site/public-brand';
import { longDate } from '@/lib/format';
import { ApiError, apiGet } from '@/lib/server/api';

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
};

/** Read once per request: the endpoint is rate limited. 'busy' stands for that limit. */
const load = cache(async (slug: string): Promise<FinderInfoDto | 'busy'> => {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(slug)) notFound();
  try {
    return await apiGet<FinderInfoDto>(`/public/finder/${slug}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    if (error instanceof ApiError && error.status === 429) return 'busy';
    throw error;
  }
});

/** The guest's choice, then the browser's language, then the couple's. */
async function languageOf(info: FinderInfoDto, searchParams: Props['searchParams']) {
  const { lang } = await searchParams;
  const preferred = [lang, await getLocale()].find((value) =>
    info.locales.includes(value as Locale),
  );
  return (preferred as Locale | undefined) ?? info.defaultLocale;
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const info = await load((await params).slug);
  const locale = info === 'busy' ? await getLocale() : await languageOf(info, searchParams);
  const t = await getTranslations({ locale, namespace: 'finder' });
  const title = info === 'busy' ? t('metaTitle') : brandedTitle(t('metaTitle'), info.brand);
  return { title, robots: { index: false, follow: false } };
}

export default async function FindPage({ params, searchParams }: Props) {
  const { slug } = await params;
  const info = await load(slug);
  if (info === 'busy') {
    const t = await getTranslations('finder');
    return (
      <main data-guest className="mx-auto max-w-md px-4 py-16 text-center">
        <h1 className="font-display text-display-l">{t('busyTitle')}</h1>
        <p className="mt-3 text-body-touch text-text-secondary">{t('busyBody')}</p>
      </main>
    );
  }
  const locale = await languageOf(info, searchParams);
  const [t, messages] = await Promise.all([
    getTranslations({ locale, namespace: 'finder' }),
    getMessages({ locale }),
  ]);
  const { brand } = info;
  const closed =
    info.state === 'not_yet'
      ? {
          title: t('notYetTitle'),
          body: info.opensOn
            ? t('notYetBody', { date: longDate(info.opensOn, locale) })
            : t('notYetNoDate'),
        }
      : info.state === 'ended'
        ? { title: t('endedTitle'), body: t('endedBody') }
        : null;

  return (
    <BrandTheme accent={brand.accentColor}>
      <main
        data-guest
        lang={locale}
        className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-4 py-6"
      >
        <header className="flex flex-wrap items-center justify-between gap-3">
          {brand.source === 'studio' ? <PublicBrand brand={brand} /> : <span />}
          <LanguageLinks locales={info.locales} current={locale} label={t('language')} />
        </header>

        <div className="text-center">
          <p className="font-display text-display-s break-words">
            {t('couple', { first: info.partner1Name, second: info.partner2Name })}
          </p>
          <h1 className="mt-2 font-display text-display-l">{closed?.title ?? t('heading')}</h1>
          {closed ? (
            <p className="mt-3 text-body-touch text-text-secondary">{closed.body}</p>
          ) : null}
        </div>

        {closed ? null : (
          <NextIntlClientProvider
            locale={locale}
            messages={{
              common: messages.common,
              errors: messages.errors,
              finder: messages.finder,
              events: { kind: messages.events.kind },
            }}
          >
            <FinderSearch
              slug={slug}
              locale={locale}
              minLetters={LIMITS.finderMinQueryLength}
              maxMatches={3}
            />
          </NextIntlClientProvider>
        )}

        {brand.poweredBy ? (
          <p className="mt-auto pt-6 text-center text-caption text-text-muted">
            {t('poweredBy', { name: getBrand().name })}
          </p>
        ) : null}
      </main>
    </BrandTheme>
  );
}

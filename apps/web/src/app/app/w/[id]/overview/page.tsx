import type { Locale } from '@wp/config/locales';
import { todayIn } from '@wp/core/time';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Notice } from '@/components/ui/inline-error';
import { daysBetween, longDateWithWeekday } from '@/lib/format';
import { requireWedding } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav'))('overview') };
}

export default async function OverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  const t = await getTranslations('overview');
  const locale = (await getLocale()) as Locale;
  const days = daysBetween(todayIn(wedding.timezone, new Date()), wedding.date);
  return (
    <>
      <header className="border-b border-line-strong pb-4 md:pb-6">
        <p className="mb-2 text-text-muted tabular-nums">
          {longDateWithWeekday(wedding.date, locale)} · {wedding.city}
        </p>
        <h1 className="font-display text-display-xl-mobile tracking-[-0.005em] lining-nums md:text-display-xl">
          {days > 0 ? t('countdown', { days }) : t(days === 0 ? 'today' : 'past')}
        </h1>
      </header>
      {wedding.archived ? <Notice className="mt-6">{t('archived')}</Notice> : null}
    </>
  );
}

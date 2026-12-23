import { isLocale } from '@wp/config/locales';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { publicMetadata } from '@/components/landing/metadata';
import { PageShell } from '@/components/landing/page-shell';
import { Closing, Faq, H2, Lead, Section, TermList } from '@/components/landing/parts';
import { PlanTable } from '@/components/landing/plan-table';
import { questions } from '@/components/landing/questions';
import { Screen } from '@/components/landing/screen';
import { SHOTS } from '@/components/landing/shots';
import { features } from '@/components/landing/site';
import { ButtonLink } from '@/components/ui/button';

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? publicMetadata(locale, 'studios') : {};
}

export default async function StudiosPage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const [t, faq] = await Promise.all([
    getTranslations({ locale, namespace: 'landing' }),
    questions(locale, ['planner', 'lapse', 'unlink', 'languages']),
  ]);
  const keys = [
    'list',
    'invite',
    'halls',
    'team',
    ...(features().studioBranding ? (['brand'] as const) : []),
  ] as const;
  const items = keys.map((key) => ({
    key,
    term: t(`studios.items.${key}.term`),
    text: t(`studios.items.${key}.text`),
  }));
  const signUp = '/register?role=organiser';
  return (
    <PageShell locale={locale} page="studios">
      <Section className="border-t-0">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-end lg:gap-16">
          <h1 className="font-display text-marketing-h1-mobile md:text-marketing-h1">
            {t('studios.title')}
          </h1>
          <div>
            <Lead>{t('studios.lead')}</Lead>
            <div className="mt-6 grid gap-2 md:flex md:flex-wrap">
              <ButtonLink href={signUp} variant="primary" size="lg">
                {t('studios.cta')}
              </ButtonLink>
              <ButtonLink href="#plans" variant="quiet" size="lg">
                {t('studios.plans')}
              </ButtonLink>
            </div>
          </div>
        </div>
        <figure className="mt-12">
          <Screen
            shot={SHOTS[locale].studio}
            phone={SHOTS[locale].studioPhone}
            alt={t('paths.studio.alt')}
            frame="art"
            priority
            className="mx-auto max-md:max-w-80"
          />
          <figcaption className="mt-3 text-caption text-text-muted max-md:text-center">
            {t('studios.caption')}
          </figcaption>
        </figure>
      </Section>

      <Section tone="sunken" labelledBy="work-title">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-20">
          <H2 id="work-title">{t('studios.work')}</H2>
          <TermList items={items} />
        </div>
      </Section>

      <Section id="plans" labelledBy="plans-title">
        <H2 id="plans-title">{t('studios.plans')}</H2>
        <div className="mt-8">
          <PlanTable locale={locale} audience="studio" />
        </div>
      </Section>

      <Faq id="faq-title" title={t('faq.title')} items={faq} />
      <Closing title={t('studios.end')} href={signUp} action={t('studios.cta')} />
    </PageShell>
  );
}

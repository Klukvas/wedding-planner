import { LIMITS } from '@wp/config/limits';
import { isLocale } from '@wp/config/locales';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { publicMetadata } from '@/components/landing/metadata';
import { PageShell } from '@/components/landing/page-shell';
import { Closing, Faq, H2, Lead, Section } from '@/components/landing/parts';
import { PlanTable } from '@/components/landing/plan-table';
import { questions } from '@/components/landing/questions';
import { ButtonLink } from '@/components/ui/button';
import { sales } from '@/lib/server/sales';

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? publicMetadata(locale, 'pricing') : {};
}

export default async function PricingPage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const [t, faq, { state, studios, full }] = await Promise.all([
    getTranslations({ locale, namespace: 'landing' }),
    questions(locale, ['pay', 'free', 'lapse', 'unlink']),
    sales(),
  ]);
  const column = 'grid gap-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-16';
  const studioNote = t(state === 'off' ? 'studios.closed' : 'studios.unknown');
  return (
    <PageShell locale={locale} page="pricing">
      <Section className="border-t-0">
        <h1 className="font-display text-marketing-h1-mobile md:text-marketing-h1">
          {t('pricing.title')}
        </h1>
        <Lead className="mt-5 max-w-xl">
          {t(
            state === 'on'
              ? 'pricing.lead'
              : state === 'off'
                ? 'pricing.closed'
                : 'pricing.overview',
          )}
        </Lead>
      </Section>

      <Section labelledBy="couple-plans">
        <div className={column}>
          <div>
            <H2 id="couple-plans">{t('pricing.couplesTitle')}</H2>
            <ButtonLink href="/register" variant="primary" size="lg" className="mt-6">
              {t('start')}
            </ButtonLink>
          </div>
          <div className="min-w-0">
            <PlanTable locale={locale} audience="couple" />
            {full ? (
              <p className="mt-4 text-caption text-text-muted">{t('pricing.currencyNote')}</p>
            ) : null}
          </div>
        </div>
      </Section>

      <Section tone="sunken" labelledBy="studio-plans">
        <div className={column}>
          <div>
            <H2 id="studio-plans">{t('pricing.studiosTitle')}</H2>
            {studios ? (
              <ButtonLink
                href="/register?role=organiser"
                variant="secondary"
                size="lg"
                className="mt-6"
              >
                {t('studios.cta')}
              </ButtonLink>
            ) : (
              <p className="mt-4 text-text-secondary">{studioNote}</p>
            )}
          </div>
          <div className="min-w-0">
            <PlanTable locale={locale} audience="studio" />
            <p className="mt-4 text-caption text-text-muted">
              {t('pricing.activeNote', { days: LIMITS.archiveAfterDays })}
            </p>
          </div>
        </div>
      </Section>

      <Faq id="faq-title" title={t('faq.title')} items={faq} />
      <Closing title={t('end.title')} href="/register" action={t('end.cta')} />
    </PageShell>
  );
}

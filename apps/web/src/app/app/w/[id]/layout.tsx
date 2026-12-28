import { getBrand } from '@wp/config/brand';
import { getFeatures } from '@wp/config/features';
import type { Locale } from '@wp/config/locales';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { BrandMark } from '@/components/access/brand-mark';
import { BrandTheme } from '@/components/access/brand-theme';
import { SalesNoticeProvider } from '@/components/billing/sales-notice';
import { PlanLinkProvider } from '@/components/billing/plan-link';
import { AccountDeletionBanner, WeddingPrivacyBanner } from '@/components/privacy/banners';
import { StudioViewOnly } from '@/components/access/studio-view-only';
import { CabinetShell } from '@/components/shell/cabinet-shell';
import { Wordmark } from '@/components/ui/wordmark';
import { longDate } from '@/lib/format';
import { visibleEntries, WEDDING_NAV } from '@/lib/nav';
import { sales } from '@/lib/server/sales';
import { requireUser, requireWedding } from '@/lib/server/session';
import { shellUser } from '@/lib/server/shell-user';

export default async function WeddingLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const me = await requireUser();
  const [wedding, offers, billing] = await Promise.all([
    requireWedding(id),
    sales(),
    getTranslations('billing'),
  ]);
  const common = await getTranslations('common');
  const locale = (await getLocale()) as Locale;
  const t = await getTranslations('access');
  const { brand } = wedding;
  const product = getBrand().name;
  const credit =
    brand.source === 'studio' ? (
      <>
        <BrandMark brand={brand} />
        {brand.poweredBy ? (
          <Wordmark
            name={t('brand.poweredBy', { product })}
            small
            className="mt-3 block !text-caption text-text-muted"
          />
        ) : null}
      </>
    ) : undefined;
  // Pages explain an archive themselves; what stops the studio is said once, above all of them.
  const studioViewOnly =
    !wedding.archived && wedding.role === 'studio' && !wedding.access.guests?.write;
  // Only where paying would lift a limit, and only for the people who can pay.
  const upgradable =
    offers.full &&
    !wedding.archived &&
    wedding.plan.key === 'couple_free' &&
    wedding.access.billing?.write;
  const notice = offers.full
    ? null
    : billing(offers.state === 'off' ? 'sales.full' : 'sales.unknown');
  const items = visibleEntries(WEDDING_NAV, {
    features: getFeatures(),
    access: wedding.access,
  }).map(({ key, path, tab, foot }) => ({ key, tab, foot, href: `/app/w/${wedding.id}/${path}` }));

  return (
    <BrandTheme accent={brand.accentColor}>
      <CabinetShell
        brandName={product}
        credit={credit}
        user={shellUser(me)}
        items={items}
        identity={{
          title: `${wedding.partner1Name} ${common('and')} ${wedding.partner2Name}`,
          subtitle: longDate(wedding.date, locale),
          names: [wedding.partner1Name, wedding.partner2Name],
          href: '/app',
        }}
      >
        {credit ? <div className="mb-4 md:hidden">{credit}</div> : null}
        {studioViewOnly ? <StudioViewOnly studioId={wedding.studio?.id} /> : null}
        <AccountDeletionBanner />
        {wedding.access.settings ? (
          <WeddingPrivacyBanner weddingId={wedding.id} timeZone={wedding.timezone} />
        ) : null}
        <SalesNoticeProvider
          message={notice}
          studioLinks={offers.studioAccess}
          manual={billing('sales.manual')}
        >
          <PlanLinkProvider weddingId={upgradable ? wedding.id : null} label={billing('upgrade')}>
            {children}
          </PlanLinkProvider>
        </SalesNoticeProvider>
      </CabinetShell>
    </BrandTheme>
  );
}

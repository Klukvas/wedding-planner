import { getBrand } from '@wp/config/brand';
import { getFeatures } from '@wp/config/features';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { SalesNoticeProvider } from '@/components/billing/sales-notice';
import { sales } from '@/lib/server/sales';
import { AccountDeletionBanner } from '@/components/privacy/banners';
import { CabinetShell } from '@/components/shell/cabinet-shell';
import { requireStudio } from '@/components/studio/server';
import { StudioSwitcher } from '@/components/studio/studio-switcher';
import { TextLink } from '@/components/ui/button';
import { Notice } from '@/components/ui/inline-error';
import { Wordmark } from '@/components/ui/wordmark';
import { STUDIO_NAV, visibleEntries } from '@/lib/nav';
import { shellUser } from '@/lib/server/shell-user';

export default async function StudioCabinetLayout({ children }: { children: ReactNode }) {
  const [{ me, studio, held }, offers, billing] = await Promise.all([
    requireStudio(),
    sales(),
    getTranslations('billing'),
  ]);
  const notice = offers.studios
    ? null
    : billing(offers.state === 'off' ? 'sales.studio' : 'sales.unknown');
  const t = await getTranslations('studio');
  const brand = getBrand().name;
  // Where a payment is being checked, its notice speaks alone: "subscribe" would be wrong there.
  const planBanner = 'mb-6 [main:has([data-held-payment])_&]:hidden';
  const billingLink = <TextLink href="/studio/billing">{billing('studio.title')}</TextLink>;
  const items = visibleEntries(STUDIO_NAV, { features: getFeatures() }).map(
    ({ key, path, tab, foot }) => ({ key, tab, foot, href: `/studio/${path}` }),
  );
  return (
    <CabinetShell
      brandName={brand}
      user={shellUser(me)}
      items={items}
      identity={{
        title: studio.name,
        subtitle: t(studio.isVenue ? 'identity.venue' : 'identity.studio'),
        names: [studio.name.replace(/^[^\p{L}\p{N}]+/u, '')],
        shape: 'square',
        href: '/studio/weddings',
      }}
      credit={
        <>
          <p className="mb-3 text-small">
            {studio.plan ? t(`plan.${studio.plan.key}`) : t(held ? 'held.plan' : 'plan.none')}
            {studio.plan ? (
              <span className="block text-caption text-text-muted">
                {studio.plan.maxActiveWeddings === null
                  ? t('plan.unlimited')
                  : t('plan.usage', {
                      used: studio.usage.activeWeddings,
                      limit: studio.plan.maxActiveWeddings,
                    })}
                {studio.usage.graceWeddings > 0 ? (
                  <span className="block">
                    {t('plan.grace', { count: studio.usage.graceWeddings })}
                  </span>
                ) : null}
              </span>
            ) : null}
          </p>
          <Wordmark name={brand} small className="text-text-muted" />
        </>
      }
    >
      {me.studios.length > 1 ? <StudioSwitcher current={studio.id} studios={me.studios} /> : null}
      <AccountDeletionBanner />
      {studio.subscriptionActive && studio.readOnly ? (
        <Notice tone="warn" role="status" className="mb-6">
          <p className="font-medium">{t('seatLocked.title')}</p>
          <p>{t(notice ? 'seatLocked.closed' : 'seatLocked.body')}</p>
        </Notice>
      ) : null}
      {studio.subscriptionActive ? null : held ? (
        <Notice tone="warn" role="status" className={planBanner} action={billingLink}>
          <p className="font-medium">{t('held.title')}</p>
          <p>{t('held.body')}</p>
        </Notice>
      ) : notice ? (
        <Notice
          role="status"
          className={`${planBanner} [main:has([data-studio-billing])_&]:hidden`}
        >
          <p className="font-medium">{t('noPlan.title')}</p>
          <p>
            {t('noPlan.closed')} {notice}
          </p>
        </Notice>
      ) : studio.usage.activeWeddings === 0 ? (
        // Nothing to lose yet: an explanation, not a warning.
        <Notice role="status" className={planBanner} action={billingLink}>
          <p className="font-medium">{t('noPlan.title')}</p>
          <p>{t('noPlan.body')}</p>
        </Notice>
      ) : (
        <Notice tone="warn" role="status" className={planBanner} action={billingLink}>
          <p className="font-medium">{t('lapsed.title')}</p>
          <p>{t(studio.role === 'owner' ? 'lapsed.body' : 'lapsed.memberBody')}</p>
        </Notice>
      )}
      <SalesNoticeProvider message={notice}>{children}</SalesNoticeProvider>
    </CabinetShell>
  );
}

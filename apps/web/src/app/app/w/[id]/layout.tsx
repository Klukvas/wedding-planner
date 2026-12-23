import { getBrand } from '@wp/config/brand';
import { getFeatures } from '@wp/config/features';
import type { Locale } from '@wp/config/locales';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { CabinetShell } from '@/components/shell/cabinet-shell';
import { longDate } from '@/lib/format';
import { visibleEntries, WEDDING_NAV } from '@/lib/nav';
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
  const wedding = await requireWedding(id);
  const common = await getTranslations('common');
  const locale = (await getLocale()) as Locale;
  const items = visibleEntries(WEDDING_NAV, {
    features: getFeatures(),
    access: wedding.access,
  }).map(({ key, path, tab, foot }) => ({ key, tab, foot, href: `/app/w/${wedding.id}/${path}` }));

  return (
    <CabinetShell
      brandName={getBrand().name}
      user={shellUser(me)}
      items={items}
      identity={{
        title: `${wedding.partner1Name} ${common('and')} ${wedding.partner2Name}`,
        subtitle: longDate(wedding.date, locale),
        names: [wedding.partner1Name, wedding.partner2Name],
        href: '/app',
      }}
    >
      {children}
    </CabinetShell>
  );
}

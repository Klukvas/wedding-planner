import { getBrand } from '@wp/config/brand';
import { getFeatures } from '@wp/config/features';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { CabinetShell } from '@/components/shell/cabinet-shell';
import { ClientMessages } from '@/i18n/client-messages';
import { STUDIO_NAV, visibleEntries } from '@/lib/nav';
import { AppProviders } from '@/lib/query/providers';
import { requireUser } from '@/lib/server/session';
import { shellUser } from '@/lib/server/shell-user';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function StudioLayout({ children }: { children: ReactNode }) {
  const me = await requireUser();
  // Switching between several studios comes with the studio package.
  const studio = me.studios[0];
  if (!studio) redirect('/app');
  const t = await getTranslations('studio');
  const items = visibleEntries(STUDIO_NAV, { features: getFeatures() }).map(
    ({ key, path, tab, foot }) => ({ key, tab, foot, href: `/studio/${path}` }),
  );
  return (
    <ClientMessages>
      <AppProviders>
        <CabinetShell
          brandName={getBrand().name}
          user={shellUser(me)}
          items={items}
          identity={{
            title: studio.name,
            subtitle: t(`role.${studio.role}`),
            names: [studio.name.replace(/^[^\p{L}\p{N}]+/u, '')],
            shape: 'square',
            href: '/studio/weddings',
          }}
        >
          {children}
        </CabinetShell>
      </AppProviders>
    </ClientMessages>
  );
}

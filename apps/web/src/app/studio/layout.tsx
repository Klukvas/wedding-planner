import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ClientMessages } from '@/i18n/client-messages';
import { AppProviders } from '@/lib/query/providers';
import { requireUser } from '@/lib/server/session';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function StudioLayout({ children }: { children: ReactNode }) {
  await requireUser();
  return (
    <ClientMessages namespaces={['studio', 'access', 'wedding', 'events']}>
      <AppProviders>{children}</AppProviders>
    </ClientMessages>
  );
}

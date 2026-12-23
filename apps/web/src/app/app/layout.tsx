import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ClientMessages } from '@/i18n/client-messages';
import { AppProviders } from '@/lib/query/providers';
import { requireUser } from '@/lib/server/session';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function AppLayout({ children }: { children: ReactNode }) {
  await requireUser();
  return (
    <ClientMessages>
      <AppProviders>{children}</AppProviders>
    </ClientMessages>
  );
}

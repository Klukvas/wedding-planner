import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { ClientMessages } from '@/i18n/client-messages';
import { AppProviders } from '@/lib/query/providers';

export const metadata: Metadata = { robots: { index: false, follow: false } };

/** Developer pages: absent from production unless UI_GALLERY=on. */
export default function DevLayout({ children }: { children: ReactNode }) {
  if (process.env.NODE_ENV === 'production' && process.env.UI_GALLERY !== 'on') notFound();
  return (
    <ClientMessages>
      <AppProviders signedIn={false}>{children}</AppProviders>
    </ClientMessages>
  );
}

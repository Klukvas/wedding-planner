import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ClientMessages } from '@/i18n/client-messages';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav'))('seating') };
}

export default function SeatingLayout({ children }: { children: ReactNode }) {
  return <ClientMessages namespaces={['seating']}>{children}</ClientMessages>;
}

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { ClientMessages } from '@/i18n/client-messages';
// The sketch is drawn in the fonts of the invitation template.
import '@/styles/fonts/templates.css';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav'))('print') };
}

export default function PrintLayout({ children }: { children: ReactNode }) {
  return <ClientMessages namespaces={['print']}>{children}</ClientMessages>;
}
